import type { Diagnostic } from '../../bridge/nativeBridge';

export interface LatexAgentContext {
  fileName: string; scopeLabelZh: string; scopeLabelEn: string; scopeFrom: number; scopeTo: number;
  excerpt: string; preambleMacros: string; diagnosticsSummary: string; charCount: number; diagCount: number;
}

export function buildLatexAgentContext(opts: { fileName: string; docText: string; selFrom: number; selTo: number; diagnostics: Diagnostic[] }): LatexAgentContext {
  const { fileName, docText, selFrom, selTo, diagnostics } = opts;
  let scopeFrom = selFrom, scopeTo = selTo, scopeLabelZh = '', scopeLabelEn = '';
  if (selTo > selFrom) {
    const lines = docText.slice(selFrom, selTo).split('\n').length;
    scopeLabelZh = `选区 ${lines} 行`; scopeLabelEn = `Selection (${lines} lines)`;
  } else {
    const re = /\\begin\{(theorem|lemma|proposition|corollary|proof|definition|remark|align\*?|equation\*?|gather\*?|table\*?|figure\*?|frame)\}[\s\S]*?\\end\{\1\}/g;
    let best: { from: number; to: number; env: string } | null = null, m: RegExpExecArray | null;
    while ((m = re.exec(docText)) !== null) if (selFrom >= m.index && selFrom <= m.index + m[0].length && (!best || m[0].length < best.to - best.from)) best = { from: m.index, to: m.index + m[0].length, env: m[1] };
    if (best) {
      scopeFrom = best.from; scopeTo = best.to; scopeLabelZh = `当前 ${best.env} 环境`; scopeLabelEn = `Current ${best.env} block`;
    } else {
      const all = docText.split('\n'); let acc = 0, cur = 0;
      for (let i = 0; i < all.length; i++) { if (acc + all[i].length + 1 > selFrom) { cur = i; break; } acc += all[i].length + 1; }
      const sLn = Math.max(0, cur - 22), eLn = Math.min(all.length - 1, cur + 22);
      let fromOff = 0; for (let i = 0; i < sLn; i++) fromOff += all[i].length + 1;
      let toOff = fromOff; for (let i = sLn; i <= eLn; i++) toOff += all[i].length + (i < all.length - 1 ? 1 : 0);
      scopeFrom = fromOff; scopeTo = Math.min(docText.length, toOff);
      scopeLabelZh = `第 ${sLn + 1}–${eLn + 1} 行上下文`; scopeLabelEn = `Lines ${sLn + 1}–${eLn + 1}`;
    }
  }
  if (scopeTo - scopeFrom > 14000) scopeTo = scopeFrom + 14000;
  const excerpt = docText.slice(scopeFrom, scopeTo), bodyIdx = docText.indexOf('\\begin{document}');
  const preambleMacros = (bodyIdx >= 0 ? docText.slice(0, bodyIdx) : docText.slice(0, 3000)).split('\n')
    .filter((ln) => /^\s*\\(?:newcommand|renewcommand|DeclareMathOperator|newtheorem|providecommand|def)\b/.test(ln)).slice(0, 40).join('\n');
  const diagnosticsSummary = diagnostics.slice(0, 12).map((d) => `[${d.severity.toUpperCase()} L${d.line}] ${d.message}`).join('\n');
  return { fileName, scopeLabelZh, scopeLabelEn, scopeFrom, scopeTo, excerpt, preambleMacros, diagnosticsSummary, charCount: excerpt.length, diagCount: diagnostics.length };
}
