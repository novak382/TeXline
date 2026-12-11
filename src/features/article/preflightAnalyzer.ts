import { L } from '../../ui/i18n';

export type PreflightSeverity = 'error' | 'warning' | 'info';
export type PreflightCategory = 'ref' | 'cite' | 'env' | 'math' | 'typography' | 'figure';
export interface PreflightFix { label: string; from: number; to: number; replacement: string; expectedOriginal: string; }
export interface PreflightIssue { id: string; severity: PreflightSeverity; category: PreflightCategory; line: number; title: string; detail: string; fix?: PreflightFix; }
export interface PreflightTodo { tag: 'TODO' | 'FIXME' | 'NOTE' | 'XXX' | 'HACK'; line: number; text: string; }
export interface PreflightStats { cjkChars: number; englishWords: number; totalWords: number; equations: number; theorems: number; figures: number; tables: number; labels: number; refs: number; citations: number; }
export interface PreflightReport { stats: PreflightStats; issues: PreflightIssue[]; todos: PreflightTodo[]; elapsedMs: number; }
export interface PreflightInput { texSource: string; extraTexSources?: string[]; bibKeys?: Set<string>; hasBibFile?: boolean; projectFigures?: string[]; }

const LITERAL_ENVS = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment']);
const DISPLAY_MATH_ENVS = new Set('equation equation* align align* gather gather* multline multline* alignat alignat* flalign flalign* eqnarray eqnarray* displaymath'.split(' '));
const THEOREM_ENVS = new Set('theorem thm lemma lem proposition prop corollary cor definition defn def remark rem example ex assumption assump claim conjecture axiom'.split(' '));
const BARE_OP_RE = /(?<![\\a-zA-Z])(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|exp|det|lim|limsup|liminf|max|min|sup|inf|arg|ker|dim|hom|deg|gcd|Pr)(?=\s*[\(\[_^{]|(?=\s+[a-zA-Z\\]))/g;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const CJK_GLOBAL_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;

const isEscaped = (s: string, idx: number) => { let bs = 0; for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++; return (bs & 1) === 1; };
const normFig = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
const stripExt = (p: string) => p.replace(/\.(pdf|png|jpg|jpeg|eps|svg|tif|tiff|bmp)$/i, '');

function stripLineComment(line: string) {
  for (let i = 0; i < line.length; i++) if (line[i] === '%' && !isEscaped(line, i)) return { code: line.slice(0, i), comment: line.slice(i + 1) };
  return { code: line, comment: '' };
}

function stripInlineVerb(code: string): string {
  if (!code.includes('\\verb') && !code.includes('\\lstinline')) return code;
  const out = code.split(''), re = /\\(?:verb\*?|lstinline(?:\[[^\]]*\])?)([^a-zA-Z\s])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const end = code.indexOf(m[1], m.index + m[0].length) >= 0 ? code.indexOf(m[1], m.index + m[0].length) + 1 : code.length;
    for (let k = m.index; k < end; k++) out[k] = ' ';
    re.lastIndex = end;
  }
  return out.join('');
}

function stripTexTextCommands(mathSlice: string): string {
  const out = mathSlice.split(''), re = /\\(?:text|textrm|textbf|textit|mathsf|texttt|mbox|hbox|operatorname\*?|label|tag)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(mathSlice)) !== null) {
    let depth = 1, j = m.index + m[0].length;
    while (j < mathSlice.length && depth > 0) {
      if (mathSlice[j] === '\\') { j += 2; continue; }
      if (mathSlice[j] === '{') depth++; else if (mathSlice[j] === '}') depth--;
      j++;
    }
    for (let k = m.index; k < j && k < out.length; k++) out[k] = ' ';
  }
  return out.join('');
}

export function analyzeManuscriptPreflight(input: PreflightInput): PreflightReport {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const text = input.texSource, lines = text.split('\n'), lineOffsets = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineOffsets.push(i + 1);

  const issues: PreflightIssue[] = [], todos: PreflightTodo[] = [];
  let seq = 0;
  const push = (item: Omit<PreflightIssue, 'id'>) => issues.push({ ...item, id: `pf-${++seq}` });

  const definedLabels = new Map<string, number>(), extraBibItems = new Set<string>();
  for (const extra of input.extraTexSources || []) {
    for (const m of extra.matchAll(/\\label\{([^}]+)\}/g)) if (!definedLabels.has(m[1].trim())) definedLabels.set(m[1].trim(), 0);
    for (const m of extra.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) extraBibItems.add(m[1].trim());
  }

  let cjkChars = 0, englishWords = 0, equations = 0, theorems = 0, figures = 0, tables = 0;
  const refUsages: { key: string; line: number }[] = [], citeUsages: { key: string; line: number }[] = [];
  const includedFigs: { raw: string; line: number }[] = [], graphicsPaths = [''], envStack: { name: string; line: number }[] = [];
  let inBody = !text.includes('\\begin{document}'), literalEnv: string | null = null;
  let inTikzEnv = 0, inDisplayMathEnv = 0, inBracketMath = false, inDoubleDollar = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const ln = idx + 1, lineOff = lineOffsets[idx], { code: rawCode, comment } = stripLineComment(lines[idx]), code = stripInlineVerb(rawCode);
    if (comment) {
      const tm = /^\s*(TODO|FIXME|NOTE|XXX|HACK)\b[:\s-]*(.*)$/i.exec(comment);
      if (tm) todos.push({ tag: tm[1].toUpperCase() as PreflightTodo['tag'], line: ln, text: (tm[2] || '').trim() || tm[1].toUpperCase() });
    }
    if (literalEnv) { if (new RegExp(`\\\\end\\s*\\{\\s*${literalEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(code)) literalEnv = null; continue; }
    if (!inBody) {
      const gp = /\\graphicspath\{((?:\{[^}]+\}\s*)+)\}/.exec(code);
      if (gp) for (const sm of gp[1].matchAll(/\{([^}]+)\}/g)) graphicsPaths.push(sm[1].trim().replace(/\\/g, '/'));
      if (/\\begin\{document\}/.test(code)) inBody = true;
      continue;
    }

    for (const em of code.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
      const kind = em[1], name = em[2].trim(), base = name.replace(/\*$/, '').toLowerCase();
      if (kind === 'begin') {
        if (LITERAL_ENVS.has(name)) { literalEnv = name; break; }
        if (name !== 'document') envStack.push({ name, line: ln });
        if (DISPLAY_MATH_ENVS.has(name)) { equations++; inDisplayMathEnv++; }
        else if (base === 'tikzpicture' || base === 'axis' || base === 'pgfpicture') inTikzEnv++;
        else if (THEOREM_ENVS.has(base)) theorems++;
        else if (base === 'figure') figures++;
        else if (base === 'table') tables++;
      } else {
        if (name === 'document') { inBody = false; continue; }
        if (DISPLAY_MATH_ENVS.has(name)) inDisplayMathEnv = Math.max(0, inDisplayMathEnv - 1);
        else if (base === 'tikzpicture' || base === 'axis' || base === 'pgfpicture') inTikzEnv = Math.max(0, inTikzEnv - 1);
        let mi = -1;
        for (let s = envStack.length - 1; s >= 0; s--) if (envStack[s].name === name) { mi = s; break; }
        if (mi === -1) push({ severity: 'error', category: 'env', line: ln, title: L(`多余的 \\end{${name}}`, `Extra \\end{${name}}`), detail: L(`未找到对应的 \\begin{${name}}`, `No matching \\begin{${name}}`) });
        else {
          while (envStack.length - 1 > mi) { const u = envStack.pop()!; push({ severity: 'error', category: 'env', line: u.line, title: L(`未闭合的 \\begin{${u.name}}`, `Unclosed \\begin{${u.name}}`), detail: L(`在第 ${ln} 行闭合 ${name} 前未闭合`, `Not closed before \\end{${name}} on line ${ln}`) }); }
          envStack.pop();
        }
      }
    }
    if (literalEnv) continue;

    for (const m of code.matchAll(/\\label\{([^}]+)\}/g)) if (m[1].trim()) definedLabels.set(m[1].trim(), ln);
    for (const m of code.matchAll(/\\(?:ref|eqref|pageref|autoref|cref|Cref|vref)\*?\{([^}]+)\}/g)) for (const k of m[1].split(',').map((s) => s.trim()).filter(Boolean)) refUsages.push({ key: k, line: ln });
    for (const m of code.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) extraBibItems.add(m[1].trim());
    for (const m of code.matchAll(/\\(?:cite|citet|citep|citeauthor|citeyear|citealp|citealt|parencite|textcite|autocite)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)) for (const k of m[1].split(',').map((s) => s.trim()).filter(Boolean)) citeUsages.push({ key: k, line: ln });
    for (const m of code.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) includedFigs.push({ raw: m[1].trim(), line: ln });

    const mathRanges: { start: number; end: number }[] = [];
    if (inDisplayMathEnv > 0) mathRanges.push({ start: 0, end: code.length });
    else {
      let cur = 0, ms = (inBracketMath || inDoubleDollar) ? 0 : -1;
      while (cur < code.length) {
        if (code[cur] === '\\' && cur + 1 < code.length) {
          const n = code[cur + 1];
          if (n === '[' && !inBracketMath && !inDoubleDollar && ms < 0) { equations++; inBracketMath = true; ms = cur + 2; }
          else if (n === ']' && inBracketMath) { mathRanges.push({ start: Math.max(0, ms), end: cur }); inBracketMath = false; ms = -1; }
          else if (n === '(' && ms < 0) ms = cur + 2;
          else if (n === ')' && ms >= 0 && !inBracketMath && !inDoubleDollar) { mathRanges.push({ start: ms, end: cur }); ms = -1; }
          cur += 2; continue;
        }
        if (code[cur] === '$' && !isEscaped(code, cur)) {
          if (code[cur + 1] === '$') {
            if (!inDoubleDollar && ms < 0) { equations++; inDoubleDollar = true; ms = cur + 2; }
            else if (inDoubleDollar) { mathRanges.push({ start: Math.max(0, ms), end: cur }); inDoubleDollar = false; ms = -1; }
            cur += 2; continue;
          }
          if (ms < 0) ms = cur + 1;
          else if (!inBracketMath && !inDoubleDollar) { mathRanges.push({ start: ms, end: cur }); ms = -1; }
        }
        cur++;
      }
      if (ms >= 0) mathRanges.push({ start: ms, end: code.length });
    }

    for (const mr of mathRanges) {
      if (mr.end <= mr.start) continue;
      const masked = stripTexTextCommands(code.slice(mr.start, mr.end));
      BARE_OP_RE.lastIndex = 0;
      let om: RegExpExecArray | null;
      while ((om = BARE_OP_RE.exec(masked)) !== null) {
        const op = om[1], from = lineOff + mr.start + om.index;
        push({ severity: 'warning', category: 'math', line: ln, title: L(`算子未转义：${op}`, `Unescaped operator: ${op}`), detail: L(`建议写作 \\${op}`, `Use \\${op}`), fix: { label: L(`改为 \\${op}`, `Use \\${op}`), from, to: from + op.length, replacement: `\\${op}`, expectedOriginal: op } });
      }
      if (CJK_RE.test(masked)) {
        const sample = masked.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/)?.[0] || L('中文', 'CJK');
        push({ severity: 'warning', category: 'math', line: ln, title: L(`公式内裸中文：${sample}`, `Bare CJK text in math: ${sample}`), detail: L(`建议包裹为 \\text{${sample}}`, `Wrap with \\text{${sample}}`) });
      }
    }

    const proseChars = code.split('');
    for (const mr of mathRanges) for (let k = Math.max(0, mr.start - 1); k < Math.min(proseChars.length, mr.end + 1); k++) proseChars[k] = ' ';
    const prose = proseChars.join('');

    if (inTikzEnv === 0 && prose.includes('"') && !/\\(?:url|href|path|verb|lstinline|tikz|draw|node)\b/.test(code)) {
      for (const qm of prose.matchAll(/(?<![\\=])"([^"\n\\]{1,120})"/g)) {
        const qs = qm.index!, qe = qs + qm[0].length;
        if (mathRanges.some((mr) => qs <= mr.end && qe >= mr.start)) continue;
        const orig = rawCode.slice(qs, qe);
        if (orig.length < 2 || orig[0] !== '"' || orig[orig.length - 1] !== '"') continue;
        const inner = orig.slice(1, -1);
        if (inner.includes('$') || inner.includes('\\')) continue;
        push({ severity: 'warning', category: 'typography', line: ln, title: L(`直引号 "${inner.slice(0, 28)}"`, `Straight quotes "${inner.slice(0, 28)}"`), detail: L(`建议使用 \`\`...''`, `Use \`\`...''`), fix: { label: L(`改为 \`\`...''`, `Use \`\`...''`), from: lineOff + qs, to: lineOff + qe, replacement: `\`\`${inner}''`, expectedOriginal: orig } });
      }
    }

    const stripped = prose
      .replace(/\\(?:begin|end|label|ref|eqref|cite\w*|usepackage|documentclass|includegraphics|bibliography\w*|input|include)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, ' ')
      .replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/[{}[\]~\\]/g, ' ');
    cjkChars += (stripped.match(CJK_GLOBAL_RE) || []).length;
    englishWords += (stripped.replace(CJK_GLOBAL_RE, ' ').match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) || []).length;
  }

  for (const u of envStack) push({ severity: 'error', category: 'env', line: u.line, title: L(`未闭合的 \\begin{${u.name}}`, `Unclosed \\begin{${u.name}}`), detail: L('至文末未闭合', 'Still open at end of document') });
  const usedLabels = new Set<string>();
  for (const r of refUsages) { usedLabels.add(r.key); if (!definedLabels.has(r.key)) push({ severity: 'error', category: 'ref', line: r.line, title: L(`未定义引用 \\ref{${r.key}}`, `Undefined reference \\ref{${r.key}}`), detail: L(`未找到 \\label{${r.key}}`, `\\label{${r.key}} not found`) }); }
  for (const [k, ln] of definedLabels) if (ln > 0 && !usedLabels.has(k)) push({ severity: 'info', category: 'ref', line: ln, title: L(`未使用的标签 \\label{${k}}`, `Unused label \\label{${k}}`), detail: L('未被引用', 'Never referenced') });

  const allBibKeys = new Set<string>([...(input.bibKeys || []), ...extraBibItems]), uniqueCited = new Set<string>();
  const canCheckCites = Boolean(input.hasBibFile) || allBibKeys.size > 0;
  for (const c of citeUsages) { uniqueCited.add(c.key); if (canCheckCites && !allBibKeys.has(c.key)) push({ severity: 'error', category: 'cite', line: c.line, title: L(`未定义文献 \\cite{${c.key}}`, `Undefined citation \\cite{${c.key}}`), detail: L(`文献库中未找到 "${c.key}"`, `"${c.key}" not found in bibliography`) }); }

  if (input.projectFigures) {
    const canon = input.projectFigures.map(normFig), exact = new Set(canon), stems = new Set(canon.map(stripExt)), matched = new Set<string>();
    for (const inc of includedFigs) {
      const rn = normFig(inc.raw); let found = false;
      for (const gp of graphicsPaths) {
        const pref = gp ? (gp.endsWith('/') ? gp : `${gp}/`).replace(/^\.\//, '').toLowerCase() : '', cand = `${pref}${rn}`, cs = stripExt(cand);
        if (exact.has(cand) || stems.has(cs)) { found = true; matched.add(cand); matched.add(cs); break; }
      }
      if (!found && !rn.includes('\\')) push({ severity: 'error', category: 'figure', line: inc.line, title: L(`缺失图片：${inc.raw}`, `Missing figure: ${inc.raw}`), detail: L('未在项目目录中找到', 'Not found in project directory') });
    }
    for (const f of canon) {
      if (!f.startsWith('figures/')) continue;
      const base = f.slice(8);
      if (!matched.has(f) && !matched.has(stripExt(f)) && !matched.has(base) && !matched.has(stripExt(base))) {
        push({ severity: 'info', category: 'figure', line: 1, title: L(`未使用的图片：${f}`, `Unused figure: ${f}`), detail: L('未被 \\includegraphics 引用', 'Not referenced by \\includegraphics') });
      }
    }
  }

  const rank: Record<PreflightSeverity, number> = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line);
  return {
    stats: { cjkChars, englishWords, totalWords: cjkChars + englishWords, equations, theorems, figures, tables, labels: definedLabels.size, refs: refUsages.length, citations: uniqueCited.size },
    issues, todos, elapsedMs: typeof performance !== 'undefined' ? Math.round((performance.now() - t0) * 10) / 10 : 0,
  };
}
