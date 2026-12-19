import type { Diagnostic } from '../../bridge/nativeBridge';

export interface LatexAgentContext {
  fileName: string; scopeLabelZh: string; scopeLabelEn: string; scopeFrom: number; scopeTo: number;
  excerpt: string; preambleMacros: string; diagnosticsSummary: string; charCount: number; diagCount: number;
}

function findLineWindowOffsets(docText: string, cursorPos: number, radiusLines = 22): { from: number; to: number; startLine: number; endLine: number } {
  const n = docText.length;
  const pos = Math.max(0, Math.min(n, cursorPos));
  // Walk backwards at most radiusLines newlines from pos (O(window) instead of O(doc) split)
  let lineStart = docText.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
  let from = lineStart;
  let backLines = 0;
  while (backLines < radiusLines && from > 0) {
    const prevNl = docText.lastIndexOf('\n', from - 2);
    from = prevNl < 0 ? 0 : prevNl + 1;
    backLines++;
  }
  // Walk forwards at most radiusLines newlines from pos
  let to = docText.indexOf('\n', pos);
  if (to < 0) to = n;
  let fwdLines = 0;
  while (fwdLines < radiusLines && to < n) {
    const nextNl = docText.indexOf('\n', to + 1);
    to = nextNl < 0 ? n : nextNl;
    fwdLines++;
  }
  // Compute 1-based startLine / endLine cleanly without allocating a full lines array
  let startLine = 1;
  for (let i = docText.indexOf('\n'); i >= 0 && i < from; i = docText.indexOf('\n', i + 1)) startLine++;
  let endLine = startLine;
  for (let i = docText.indexOf('\n', from); i >= 0 && i < to; i = docText.indexOf('\n', i + 1)) endLine++;
  return { from, to, startLine, endLine };
}

export function buildLatexAgentContext(opts: { fileName: string; docText: string; selFrom: number; selTo: number; diagnostics: Diagnostic[] }): LatexAgentContext {
  const { fileName, docText, selFrom, selTo, diagnostics } = opts;
  let scopeFrom = selFrom, scopeTo = selTo, scopeLabelZh = '', scopeLabelEn = '';
  if (selTo > selFrom) {
    const lines = docText.slice(selFrom, selTo).split('\n').length;
    scopeLabelZh = `选区 ${lines} 行`; scopeLabelEn = `Selection (${lines} lines)`;
  } else {
    const winStart = Math.max(0, selFrom - 16000);
    const winEnd = Math.min(docText.length, selFrom + 16000);
    const localSlice = docText.slice(winStart, winEnd);
    const relCursor = selFrom - winStart;
    const re = /\\begin\{(theorem|lemma|proposition|corollary|proof|definition|remark|align\*?|equation\*?|gather\*?|table\*?|figure\*?|frame)\}[\s\S]*?\\end\{\1\}/g;
    let best: { from: number; to: number; env: string } | null = null, m: RegExpExecArray | null;
    while ((m = re.exec(localSlice)) !== null) {
      if (relCursor >= m.index && relCursor <= m.index + m[0].length && (!best || m[0].length < best.to - best.from)) {
        best = { from: winStart + m.index, to: winStart + m.index + m[0].length, env: m[1] };
      }
    }
    if (best) {
      scopeFrom = best.from; scopeTo = best.to; scopeLabelZh = `当前 ${best.env} 环境`; scopeLabelEn = `Current ${best.env} block`;
    } else {
      const win = findLineWindowOffsets(docText, selFrom, 22);
      scopeFrom = win.from; scopeTo = win.to;
      scopeLabelZh = `第 ${win.startLine}–${win.endLine} 行上下文`; scopeLabelEn = `Lines ${win.startLine}–${win.endLine}`;
    }
  }
  if (scopeTo - scopeFrom > 14000) scopeTo = scopeFrom + 14000;
  const excerpt = docText.slice(scopeFrom, scopeTo), bodyIdx = docText.indexOf('\\begin{document}');
  const preambleMacros = (bodyIdx >= 0 ? docText.slice(0, bodyIdx) : docText.slice(0, 3000)).split('\n')
    .filter((ln) => /^\s*\\(?:newcommand|renewcommand|DeclareMathOperator|newtheorem|providecommand|def)\b/.test(ln)).slice(0, 40).join('\n');
  const diagnosticsSummary = diagnostics.slice(0, 12).map((d) => `[${d.severity.toUpperCase()} L${d.line}] ${d.message}`).join('\n');
  return { fileName, scopeLabelZh, scopeLabelEn, scopeFrom, scopeTo, excerpt, preambleMacros, diagnosticsSummary, charCount: excerpt.length, diagCount: diagnostics.length };
}
