import { dirnamePath as dirnameOf, joinPlatformPath } from '../bridge/platform';
const BLOCKED_MACROS = new Set(
  'begin end documentclass usepackage RequirePackage newcommand renewcommand providecommand def edef gdef xdef let input include subfile label ref eqref pageref autoref cref Cref cite citet citep section subsection subsubsection chapter part paragraph title author date maketitle left right bigl bigr Bigl Bigr biggl biggr Biggl Biggr frac dfrac tfrac sqrt sum prod int iint iiint oint lim text textbf textit textrm texttt mathbb mathcal mathbf mathrm mathsf mathfrak boldsymbol bm operatorname hline quad qquad par item caption includegraphics bibliography bibliographystyle'
    .split(' ').map((w) => '\\' + w)
);
const UNSAFE_BODY_RE = /\\(?:expandafter|csname|endcsname|catcode|makeatletter|makeatother|futurelet|afterassignment|def|edef|xdef|gdef|let|ifx|ifmmode|ifcsname|ifnum|ifdim|@ifstar|@ifnextchar|NewDocumentCommand|DeclareDocumentCommand|input|include|write|openout|immediate)\b/;
const MAX_MACROS = 250, MAX_BODY_LEN = 300, MAX_INCLUDES = 12;

const isEscaped = (s: string, idx: number) => { let bs = 0; for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++; return (bs & 1) === 1; };

function stripCommentsAndVerbatim(src: string): string {
  const ranges = computeVerbatimRanges(src);
  let noVerb = src;
  if (ranges.length > 0) {
    let out = '';
    let last = 0;
    for (const r of ranges) {
      out += src.slice(last, r.from);
      last = r.to;
    }
    noVerb = out + src.slice(last);
  }
  if (noVerb.indexOf('%') === -1) return noVerb;
  return noVerb.split('\n').map((line) => {
    const pct = line.indexOf('%');
    if (pct === -1) return line;
    for (let i = pct; i < line.length; i++) if (line[i] === '%' && !isEscaped(line, i)) return line.slice(0, i);
    return line;
  }).join('\n');
}

const skipWs = (s: string, i: number) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };

function readGroup(s: string, openIdx: number, o: '{' | '[', c: '}' | ']'): { content: string; end: number } | null {
  if (s[openIdx] !== o) return null;
  let d = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === o) d++;
    else if (s[i] === c && --d === 0) return { content: s.slice(openIdx + 1, i), end: i + 1 };
  }
  return null;
}

function readCtrl(s: string, i: number): { name: string; end: number } | null {
  if (s[i] !== '\\') return null;
  let j = i + 1; while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
  return j > i + 1 ? { name: s.slice(i, j), end: j } : null;
}

function readMacroTarget(s: string, pos: number): { name: string; end: number } | null {
  if (s[pos] === '{') { const g = readGroup(s, pos, '{', '}'); return g ? { name: g.content.trim(), end: g.end } : null; }
  return s[pos] === '\\' ? readCtrl(s, pos) : null;
}

function isSafeMacro(name: string, body: string): boolean {
  const t = body.trim();
  return /^\\[a-zA-Z]{1,40}$/.test(name) && !BLOCKED_MACROS.has(name) && Boolean(t) && t.length <= MAX_BODY_LEN
    && !UNSAFE_BODY_RE.test(t) && !t.includes('@') && !new RegExp(`\\\\${name.slice(1)}(?![a-zA-Z])`).test(t);
}

const HAS_MACRO_DECL_RE = /\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|def)\b/;
const MACRO_DECL_SCAN_RE = /\\(?:(?:re)?newcommand|providecommand|DeclareMathOperator|def)(?![a-zA-Z@])/g;
const VERBATIM_OPEN_RE = /\\begin\{((?:verbatim|Verbatim|lstlisting|minted|comment)\*?)\}/g;

export interface ExtractedMacroSignature {
  cmd: string;
  args: number;
  optionalDefault?: string;
  kind: 'macro' | 'operator';
  body?: string;
}

function isCommentedAt(src: string, idx: number): boolean {
  const lineStart = src.lastIndexOf('\n', idx - 1) + 1;
  for (let i = lineStart; i < idx; i++) {
    if (src.charCodeAt(i) === 37 /* % */ && !isEscaped(src, i)) return true;
  }
  return false;
}

function computeVerbatimRanges(src: string): { from: number; to: number }[] {
  if (!src.includes('\\begin{')) return [];
  const ranges: { from: number; to: number }[] = [];
  VERBATIM_OPEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VERBATIM_OPEN_RE.exec(src)) !== null) {
    if (isEscaped(src, m.index) || isCommentedAt(src, m.index)) continue;
    const envName = m[1];
    const closeToken = `\\end{${envName}}`;
    let searchFrom = m.index + m[0].length;
    let closeEnd = src.length;
    while (searchFrom < src.length) {
      const closeIdx = src.indexOf(closeToken, searchFrom);
      if (closeIdx < 0) break;
      if (!isEscaped(src, closeIdx)) {
        closeEnd = closeIdx + closeToken.length;
        break;
      }
      searchFrom = closeIdx + closeToken.length;
    }
    ranges.push({ from: m.index, to: closeEnd });
    VERBATIM_OPEN_RE.lastIndex = closeEnd;
  }
  return ranges;
}

function inRanges(pos: number, ranges: { from: number; to: number }[]): boolean {
  for (const r of ranges) {
    if (pos < r.from) return false;
    if (pos < r.to) return true;
  }
  return false;
}

/**
 * Extracts document-defined LaTeX macros (`\newcommand*`, `\renewcommand*`,
 * `\providecommand*`, `\DeclareMathOperator*`, `\def`) with exact argument counts
 * and optional default arguments for completion snippets. Jumps directly between
 * macro declarations without splitting the entire document so 50k-line books stay <1ms.
 */
export function extractMacroSignatures(texSource: string): ExtractedMacroSignature[] {
  if (!HAS_MACRO_DECL_RE.test(texSource)) return [];
  const verbRanges = computeVerbatimRanges(texSource);
  const byCmd = new Map<string, ExtractedMacroSignature>();

  MACRO_DECL_SCAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MACRO_DECL_SCAN_RE.exec(texSource)) !== null && byCmd.size < MAX_MACROS) {
    if (isEscaped(texSource, m.index) || isCommentedAt(texSource, m.index) || inRanges(m.index, verbRanges)) continue;
    const decl = m[0];
    let pos = m.index + decl.length;

    if (decl === '\\newcommand' || decl === '\\renewcommand' || decl === '\\providecommand') {
      if (texSource[pos] === '*') pos++;
      const mt = readMacroTarget(texSource, skipWs(texSource, pos));
      if (!mt || !/^\\[a-zA-Z@]{1,40}$/.test(mt.name)) continue;
      pos = skipWs(texSource, mt.end);
      let args = 0;
      let optionalDefault: string | undefined;
      if (texSource[pos] === '[') {
        const g1 = readGroup(texSource, pos, '[', ']');
        if (!g1) continue;
        const parsed = parseInt(g1.content.trim(), 10);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 9) args = parsed;
        pos = skipWs(texSource, g1.end);
        if (texSource[pos] === '[') {
          const g2 = readGroup(texSource, pos, '[', ']');
          if (!g2) continue;
          optionalDefault = g2.content.trim();
          pos = skipWs(texSource, g2.end);
        }
      }
      const body = readGroup(texSource, pos, '{', '}');
      const preview = body ? body.content.replace(/\s+/g, ' ').trim().slice(0, 48) : undefined;
      byCmd.set(mt.name, { cmd: mt.name, args, optionalDefault, kind: 'macro', body: preview });
      if (body) MACRO_DECL_SCAN_RE.lastIndex = body.end;
      continue;
    }

    if (decl === '\\DeclareMathOperator') {
      if (texSource[pos] === '*') pos++;
      const mt = readMacroTarget(texSource, skipWs(texSource, pos));
      if (!mt || !/^\\[a-zA-Z@]{1,40}$/.test(mt.name)) continue;
      const body = readGroup(texSource, skipWs(texSource, mt.end), '{', '}');
      const opText = body ? body.content.replace(/\s+/g, ' ').trim().slice(0, 48) : undefined;
      byCmd.set(mt.name, { cmd: mt.name, args: 0, kind: 'operator', body: opText });
      if (body) MACRO_DECL_SCAN_RE.lastIndex = body.end;
      continue;
    }

    if (decl === '\\def') {
      const target = readCtrl(texSource, skipWs(texSource, pos));
      if (!target || !/^\\[a-zA-Z]{1,40}$/.test(target.name)) continue;
      let p = skipWs(texSource, target.end);
      let args = 0;
      while (p < texSource.length && texSource[p] === '#' && /[1-9]/.test(texSource[p + 1] || '')) {
        args = Math.max(args, parseInt(texSource[p + 1], 10));
        p = skipWs(texSource, p + 2);
      }
      const body = texSource[p] === '{' ? readGroup(texSource, p, '{', '}') : null;
      if (!body) continue;
      const preview = body.content.replace(/\s+/g, ' ').trim().slice(0, 48);
      if (!byCmd.has(target.name)) {
        byCmd.set(target.name, { cmd: target.name, args, kind: 'macro', body: preview });
      }
      MACRO_DECL_SCAN_RE.lastIndex = body.end;
    }
  }

  return Array.from(byCmd.values());
}

/**
 * Builds the completion display label and tabstop snippet body for a macro signature
 * with exact argument count placeholders.
 */
export function buildMacroSnippet(sig: ExtractedMacroSignature): { label: string; insertText: string; isSnippet: boolean } {
  if (sig.args <= 0) {
    return { label: sig.cmd, insertText: sig.cmd, isSnippet: false };
  }
  const hasOpt = sig.optionalDefault !== undefined;
  const mandatoryCount = hasOpt ? Math.max(0, sig.args - 1) : sig.args;
  const shownBraces = '{…}'.repeat(Math.min(mandatoryCount, 3)) + (mandatoryCount > 3 ? '…' : '');
  const label = hasOpt ? `${sig.cmd}[…]${shownBraces}` : `${sig.cmd}${shownBraces}`;

  let insertText = sig.cmd;
  let stopIdx = 1;
  if (hasOpt) {
    const safeDefault = (sig.optionalDefault || '').replace(/}/g, '\\}');
    insertText += safeDefault ? `[\${${stopIdx++}:${safeDefault}}]` : `[\${${stopIdx++}}]`;
  }
  for (let i = 0; i < mandatoryCount; i++) {
    insertText += `{\${${stopIdx++}}}`;
  }
  insertText += '$0';
  return { label, insertText, isSnippet: true };
}

export function extractLatexMacros(texSource: string, target: Record<string, string> = {}): Record<string, string> {
  if (!HAS_MACRO_DECL_RE.test(texSource)) return target;
  const src = stripCommentsAndVerbatim(texSource);
  // Jump between declarations instead of allocating a control sequence for every math command.
  const declaration = /\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|def)(?![a-zA-Z])/g;
  let count = Object.keys(target).length;
  for (let i = 0; i < src.length && count < MAX_MACROS;) {
    declaration.lastIndex = i;
    const match = declaration.exec(src);
    if (!match) break;
    if (isEscaped(src, match.index)) { i = declaration.lastIndex; continue; }
    const name = match[0];
    let pos = declaration.lastIndex;
    if (name === '\\newcommand' || name === '\\renewcommand' || name === '\\providecommand') {
      if (src[pos] === '*') pos++;
      const mt = readMacroTarget(src, skipWs(src, pos));
      if (!mt) { i = pos + 1; continue; }
      pos = skipWs(src, mt.end);
      let hasDefault = false;
      if (src[pos] === '[') {
        const g1 = readGroup(src, pos, '[', ']'); if (!g1) { i = pos + 1; continue; }
        pos = skipWs(src, g1.end);
        if (src[pos] === '[') { const g2 = readGroup(src, pos, '[', ']'); if (!g2) { i = pos + 1; continue; } pos = skipWs(src, g2.end); hasDefault = true; }
      }
      const body = readGroup(src, pos, '{', '}');
      if (!body) { i = pos + 1; continue; }
      if (!hasDefault && isSafeMacro(mt.name, body.content)) { if (!(mt.name in target)) count++; target[mt.name] = body.content.trim(); }
      i = body.end; continue;
    }
    if (name === '\\DeclareMathOperator') {
      const starred = src[pos] === '*'; if (starred) pos++;
      const mt = readMacroTarget(src, skipWs(src, pos));
      if (!mt) { i = pos + 1; continue; }
      const body = readGroup(src, skipWs(src, mt.end), '{', '}');
      if (!body) { i = pos + 1; continue; }
      const op = body.content.trim(), exp = starred ? `\\operatorname*{${op}}` : `\\operatorname{${op}}`;
      if (op && isSafeMacro(mt.name, exp)) { if (!(mt.name in target)) count++; target[mt.name] = exp; }
      i = body.end; continue;
    }
    if (name === '\\def') {
      const m = readCtrl(src, skipWs(src, pos));
      if (!m) { i = pos + 1; continue; }
      const after = skipWs(src, m.end);
      const body = src[after] === '{' ? readGroup(src, after, '{', '}') : null;
      if (body) {
        if (isSafeMacro(m.name, body.content)) { if (!(m.name in target)) count++; target[m.name] = body.content.trim(); }
        i = body.end; continue;
      }
      i = m.end; continue;
    }
    i = pos;
  }
  return target;
}

function resolveTexInclude(baseDir: string, raw: string): string | null {
  const c = raw.trim().replace(/^["']|["']$/g, '');
  if (!baseDir || !c || c.includes(':') || c.startsWith('/') || c.startsWith('\\')) return null;
  const parts = c.replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((s) => s === '..' || s === '.')) return null;
  const rel = parts.join('/');
  return joinPlatformPath(baseDir, /\.[a-zA-Z0-9]+$/.test(rel) ? rel : rel + '.tex');
}

export async function extractProjectMacros(mainText: string, mainPath: string, readFileFn?: (absPath: string) => Promise<string | null>): Promise<Record<string, string>> {
  const macros: Record<string, string> = {}, baseDir = mainPath ? dirnameOf(mainPath) : '', visited = new Set<string>();
  if (mainPath) visited.add(mainPath.toLowerCase());
  let loaded = 0;
  const visit = async (src: string, curDir: string, depth: number): Promise<void> => {
    if (!readFileFn || depth > 2 || loaded >= MAX_INCLUDES) return;
    if (!src.includes('\\input') && !src.includes('\\include')) return;
    const re = /\\(?:input|include)\s*\{([^}]+)\}/g, clean = stripCommentsAndVerbatim(src);
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null && loaded < MAX_INCLUDES) {
      const abs = resolveTexInclude(baseDir || curDir, m[1].trim());
      if (!abs || visited.has(abs.toLowerCase())) continue;
      visited.add(abs.toLowerCase()); loaded++;
      const content = await readFileFn(abs).catch(() => null);
      if (content != null) { extractLatexMacros(content, macros); await visit(content, dirnameOf(abs), depth + 1); }
    }
  };
  await visit(mainText, baseDir, 1);
  extractLatexMacros(mainText, macros);
  return macros;
}
