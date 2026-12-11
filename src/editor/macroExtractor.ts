const BLOCKED_MACROS = new Set(
  'begin end documentclass usepackage RequirePackage newcommand renewcommand providecommand def edef gdef xdef let input include subfile label ref eqref pageref autoref cref Cref cite citet citep section subsection subsubsection chapter part paragraph title author date maketitle left right bigl bigr Bigl Bigr biggl biggr Biggl Biggr frac dfrac tfrac sqrt sum prod int iint iiint oint lim text textbf textit textrm texttt mathbb mathcal mathbf mathrm mathsf mathfrak boldsymbol bm operatorname hline quad qquad par item caption includegraphics bibliography bibliographystyle'
    .split(' ').map((w) => '\\' + w)
);
const UNSAFE_BODY_RE = /\\(?:expandafter|csname|endcsname|catcode|makeatletter|makeatother|futurelet|afterassignment|def|edef|xdef|gdef|let|ifx|ifmmode|ifcsname|ifnum|ifdim|@ifstar|@ifnextchar|NewDocumentCommand|DeclareDocumentCommand|input|include|write|openout|immediate)\b/;
const MAX_MACROS = 250, MAX_BODY_LEN = 300, MAX_INCLUDES = 12;

const isEscaped = (s: string, idx: number) => { let bs = 0; for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++; return (bs & 1) === 1; };

function stripCommentsAndVerbatim(src: string): string {
  const noVerb = src.includes('\\begin{')
    ? src.replace(/\\begin\{(verbatim|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\{\1\}/g, '')
    : src;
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

export function extractLatexMacros(texSource: string, target: Record<string, string> = {}): Record<string, string> {
  if (!HAS_MACRO_DECL_RE.test(texSource)) return target;
  const src = stripCommentsAndVerbatim(texSource);
  let count = Object.keys(target).length;
  for (let i = 0; i < src.length && count < MAX_MACROS;) {
    if (src[i] !== '\\') { i++; continue; }
    const cs = readCtrl(src, i);
    if (!cs) { i += 2; continue; }
    let pos = cs.end;
    if (cs.name === '\\newcommand' || cs.name === '\\renewcommand' || cs.name === '\\providecommand') {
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
    if (cs.name === '\\DeclareMathOperator') {
      const starred = src[pos] === '*'; if (starred) pos++;
      const mt = readMacroTarget(src, skipWs(src, pos));
      if (!mt) { i = pos + 1; continue; }
      const body = readGroup(src, skipWs(src, mt.end), '{', '}');
      if (!body) { i = pos + 1; continue; }
      const op = body.content.trim(), exp = starred ? `\\operatorname*{${op}}` : `\\operatorname{${op}}`;
      if (op && isSafeMacro(mt.name, exp)) { if (!(mt.name in target)) count++; target[mt.name] = exp; }
      i = body.end; continue;
    }
    if (cs.name === '\\def') {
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

const dirnameOf = (p: string) => { const n = p.replace(/\//g, '\\'), i = n.lastIndexOf('\\'); return i >= 0 ? n.slice(0, i) : ''; };

function resolveTexInclude(baseDir: string, raw: string): string | null {
  const c = raw.trim().replace(/^["']|["']$/g, '');
  if (!baseDir || !c || c.includes(':') || c.startsWith('/') || c.startsWith('\\')) return null;
  const parts = c.replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((s) => s === '..' || s === '.')) return null;
  const rel = parts.join('\\'), joined = `${baseDir}\\${/\.[a-zA-Z0-9]+$/.test(rel) ? rel : `${rel}.tex`}`;
  return joined.toLowerCase().startsWith(baseDir.toLowerCase() + '\\') ? joined : null;
}

export async function extractProjectMacros(mainText: string, mainPath: string, readFileFn?: (absPath: string) => Promise<string | null>): Promise<Record<string, string>> {
  const macros: Record<string, string> = {}, baseDir = mainPath ? dirnameOf(mainPath) : '', visited = new Set<string>();
  if (mainPath) visited.add(mainPath.replace(/\//g, '\\').toLowerCase());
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
