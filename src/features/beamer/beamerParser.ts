import { L, isEnUi } from '../../ui/i18n';

export interface BeamerFrame {
  index: number;
  title: string;
  subtitle: string;
  sectionTitle: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  isCover: boolean;
  isBackup: boolean;
  isAgainFrame: boolean;
  isFragile?: boolean;
  againTarget?: string;
  frameLabel: string;
  hasExplicitLabel: boolean;
  estimatedSteps: number;
  notes: string[];
  rawSource: string;
}

export interface BeamerDocMeta {
  title: string;
  subtitle: string;
  author: string;
  institute: string;
  date: string;
  theme: string;
  colorTheme: string;
  fontTheme: string;
  aspectRatio: string;
}

export interface BeamerLayoutCard {
  id: string;
  name: string;
  schematic: string;
  template: string;
  isCustom?: boolean;
}

export interface BeamerReorderResult {
  ok: boolean;
  reason?: 'invalid-index' | 'no-op' | 'cross-section' | 'cross-appendix';
  text: string;
  newIndex: number;
  changedFrom: number;
  changedTo: number;
  replacement: string;
}

interface BeamerMarker {
  offset: number;
  endOffset: number;
  kind: 'section' | 'appendix';
  title?: string;
}

const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment']);

export function getBuiltinBeamerLayouts(): BeamerLayoutCard[] {
  const en = isEnUi();
  return [
    { id: 'bullets', name: en ? 'Bullet Points' : '要点列表', schematic: '▪ ────\n▪ ────\n▪ ────', template: en ? `\\begin{frame}{New Slide}\n  \\begin{itemize}\n    \\item First point\n    \\item Second point\n    \\item Third point\n  \\end{itemize}\n\\end{frame}\n` : `\\begin{frame}{新幻灯片}\n  \\begin{itemize}\n    \\item 要点一\n    \\item 要点二\n    \\item 要点三\n  \\end{itemize}\n\\end{frame}\n` },
    { id: 'columns', name: en ? 'Two Columns' : '双栏对比', schematic: '┌──┐ ┌──┐\n│  │ │  │\n└──┘ └──┘', template: en ? `\\begin{frame}{Comparison}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      Left column\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      Right column\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` : `\\begin{frame}{双栏对比}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      左侧内容\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      右侧内容\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` },
    { id: 'figure', name: en ? 'Figure & Notes' : '图文并排', schematic: en ? '┌──┐ ───\n│Fg│ ───\n└──┘ ───' : '┌──┐ ───\n│图│ ───\n└──┘ ───', template: en ? `\\begin{frame}{Figure Overview}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{Figure area}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item Key observation\n        \\item Takeaway\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` : `\\begin{frame}{图文说明}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{图示区域}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item 核心现象\n        \\item 结论解读\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` },
    { id: 'formula', name: en ? 'Key Equation' : '核心公式', schematic: '  f(x)=…\n ────────', template: en ? `\\begin{frame}{Main Identity}\n  The key determinant identity reads:\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n` : `\\begin{frame}{核心推导}\n  主要恒等式如下：\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n` },
    { id: 'theorem', name: en ? 'Theorem Box' : '定理框', schematic: en ? '┌ Thm ───┐\n│  …     │\n└────────┘' : '┌ 定理 ──┐\n│  …    │\n└───────┘', template: en ? `\\begin{frame}{Main Theorem}\n  \\begin{theorem}[Spectral Bound]\n    Under regularity conditions, the estimator satisfies a uniform convergence rate.\n  \\end{theorem}\n\\end{frame}\n` : `\\begin{frame}{主要定理}\n  \\begin{theorem}[核心估计]\n    在适当正则条件下，估计量满足一致收敛界。\n  \\end{theorem}\n\\end{frame}\n` },
    { id: 'example', name: en ? 'Example Card' : '示例卡片', schematic: en ? '┌ Ex ────┐\n│  …     │\n└────────┘' : '┌ 示例 ──┐\n│  …    │\n└───────┘', template: en ? `\\begin{frame}{Numerical Example}\n  \\begin{example}\n    For $n = 1000, c = 3$, the spectral gap cleanly separates from the bulk.\n  \\end{example}\n\\end{frame}\n` : `\\begin{frame}{数值示例}\n  \\begin{example}\n    给定参数 $n = 1000, c = 3$，谱间隙呈现显著分离。\n  \\end{example}\n\\end{frame}\n` },
  ];
}
export const BUILTIN_BEAMER_LAYOUTS: BeamerLayoutCard[] = getBuiltinBeamerLayouts();

export const isBeamerDocument = (text: string) => /\\documentclass(?:\[[^\]]*\])?\{(?:ctex)?beamer\}/.test(text.slice(0, 4096));

export function hasBalancedBraces(s: string): boolean {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') d++; else if (s[i] === '}' && --d < 0) return false;
  }
  return d === 0;
}

function isEscaped(text: string, idx: number): boolean {
  let bs = 0;
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) bs++;
  return (bs & 1) === 1;
}

function isInsideLineComment(text: string, idx: number): boolean {
  const lineStart = text.lastIndexOf('\n', idx - 1) + 1;
  for (let i = lineStart; i < idx; i++) {
    if (text[i] === '%' && !isEscaped(text, i)) return true;
  }
  return false;
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLine(lineStarts: number[], off: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function skipWsAndComments(text: string, cur: number): number {
  const n = text.length;
  while (cur < n) {
    const ch = text[cur];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      cur++;
    } else if (ch === '%') {
      const nl = text.indexOf('\n', cur + 1);
      cur = nl === -1 ? n : nl + 1;
    } else {
      break;
    }
  }
  return cur;
}

function extractGroup(text: string, openIdx: number): { content: string; endIdx: number } | null {
  if (text[openIdx] !== '{') return null;
  let d = 1;
  let i = openIdx + 1;
  while (i < text.length && d > 0) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === '{') d++;
    else if (ch === '}') d--;
    i++;
  }
  return d === 0 ? { content: text.slice(openIdx + 1, i - 1), endIdx: i } : null;
}

function extractBracketGroup(text: string, openIdx: number): { content: string; endIdx: number } | null {
  if (text[openIdx] !== '[') return null;
  let bracketDepth = 1;
  let braceDepth = 0;
  let i = openIdx + 1;
  while (i < text.length && bracketDepth > 0) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '%') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    else if (braceDepth === 0) {
      if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth--;
    }
    i++;
  }
  return bracketDepth === 0 ? { content: text.slice(openIdx + 1, i - 1), endIdx: i } : null;
}

function extractAngleGroup(text: string, openIdx: number): { content: string; endIdx: number } | null {
  if (text[openIdx] !== '<') return null;
  let i = openIdx + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '>') return { content: text.slice(openIdx + 1, i), endIdx: i + 1 };
    if (ch === '\n' && text[i - 1] === '\n') break;
    i++;
  }
  return null;
}

function cleanBeamerTitleText(raw: string): string {
  const stripped = raw
    .split(/\r?\n/)
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '%' && !isEscaped(line, i)) return line.slice(0, i);
      }
      return line;
    })
    .join(' ');
  return stripped.replace(/\s+/g, ' ').trim();
}

function stripCommentsFromOptions(optText: string): string {
  return optText
    .split(/\r?\n/)
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '%' && !isEscaped(line, i)) return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

function advanceFrameHeader(raw: string): { cur: number; frameLabel: string; isFragile: boolean } {
  const openMatch = /^\\begin\s*\{frame\}/.exec(raw);
  let cur = openMatch ? openMatch[0].length : '\\begin{frame}'.length;
  let frameLabel = '';
  let isFragile = false;

  // Beamer accepts optional <overlay>, [<default-overlay>], and [options] in flexible order across lines/comments
  for (let pass = 0; pass < 4; pass++) {
    cur = skipWsAndComments(raw, cur);
    if (raw[cur] === '<') {
      const ag = extractAngleGroup(raw, cur);
      if (ag) { cur = ag.endIdx; continue; }
    }
    if (raw[cur] === '[') {
      const bg = extractBracketGroup(raw, cur);
      if (bg) {
        const cleanOpt = stripCommentsFromOptions(bg.content);
        if (!cleanOpt.trim().startsWith('<')) {
          if (/\bfragile\b/.test(cleanOpt)) isFragile = true;
          const lm = /\blabel\s*=\s*(?:\{([^}]+)\}|([a-zA-Z0-9_:\-.]+))/.exec(cleanOpt);
          if (lm) frameLabel = (lm[1] || lm[2] || '').trim();
        }
        cur = bg.endIdx;
        continue;
      }
    }
    break;
  }

  cur = skipWsAndComments(raw, cur);
  return { cur, frameLabel, isFragile };
}

function findMatchingEndFrame(text: string, bodyStart: number): { start: number; end: number } | null {
  const n = text.length;
  let i = bodyStart;
  let verbatimEnv: string | null = null;

  while (i < n) {
    const ch = text[i];

    if (verbatimEnv) {
      if (ch === '\\' && text.startsWith('\\end', i)) {
        const m = /^\\end\s*\{([^}]+)\}/.exec(text.slice(i, i + 64));
        if (m && m[1].trim() === verbatimEnv) {
          verbatimEnv = null;
          i += m[0].length;
          continue;
        }
      }
      i++;
      continue;
    }

    if (ch === '%' && !isEscaped(text, i)) {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 ? n : nl + 1;
      continue;
    }

    if (ch === '\\') {
      // Skip inline \verb|...| and \verb*|...|
      if (text.startsWith('\\verb', i) && !/[a-zA-Z]/.test(text[i + 5] || '')) {
        let j = i + 5;
        if (text[j] === '*') j++;
        const delim = text[j];
        if (delim && delim !== '\n' && delim !== '\r') {
          const close = text.indexOf(delim, j + 1);
          const nl = text.indexOf('\n', j + 1);
          if (close !== -1 && (nl === -1 || close < nl)) {
            i = close + 1;
            continue;
          }
        }
      }

      if (text.startsWith('\\begin', i)) {
        const m = /^\\begin\s*\{([^}]+)\}/.exec(text.slice(i, i + 64));
        if (m) {
          const envName = m[1].trim();
          if (VERBATIM_ENVS.has(envName)) {
            verbatimEnv = envName;
            i += m[0].length;
            continue;
          }
        }
      }

      if (text.startsWith('\\end', i)) {
        const m = /^\\end\s*\{frame\}/.exec(text.slice(i, i + 32));
        if (m) {
          return { start: i, end: i + m[0].length };
        }
      }
      i += 2;
      continue;
    }

    i++;
  }
  return null;
}

function findUncommentedCommandGroup(raw: string, cmdName: string): { openBrace: number; content: string; endIdx: number } | null {
  const re = new RegExp(`\\\\${cmdName}(?:\\[[^\\]]*\\])?(?:<[^>]*>)?\\s*\\{`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (isInsideLineComment(raw, m.index)) continue;
    const openBrace = m.index + m[0].length - 1;
    const g = extractGroup(raw, openBrace);
    if (g) return { openBrace, content: g.content, endIdx: g.endIdx };
  }
  return null;
}

function extractNotes(src: string): string[] {
  const out: string[] = [];
  const re = /\\note(?:\[[^\]]*\])?(?:<[^>]*>)?\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (isInsideLineComment(src, m.index)) continue;
    const g = extractGroup(src, m.index + m[0].length - 1);
    if (g) {
      out.push(g.content.trim());
      re.lastIndex = g.endIdx;
    }
  }
  return out;
}

function estimateOverlaySteps(src: string): number {
  let steps = 1;
  const lines = src.split('\n');
  for (const line of lines) {
    let code = line;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '%' && !isEscaped(line, i)) { code = line.slice(0, i); break; }
    }
    const pauses = code.match(/\\pause\b/g);
    if (pauses) steps += pauses.length;
    for (const m of code.matchAll(/<([0-9,\-]+)>/g)) {
      for (const n of m[1].match(/\d+/g) || []) {
        steps = Math.max(steps, parseInt(n, 10));
      }
    }
  }
  return Math.min(40, steps);
}

function parseBeamerMarkers(text: string): BeamerMarker[] {
  const markers: BeamerMarker[] = [];
  const secRe = /\\section\*?(?=[\s\[{])/g;
  let m: RegExpExecArray | null;
  while ((m = secRe.exec(text)) !== null) {
    if (isInsideLineComment(text, m.index)) continue;
    let cur = skipWsAndComments(text, m.index + m[0].length);
    if (text[cur] === '[') {
      const opt = extractBracketGroup(text, cur);
      if (opt) cur = skipWsAndComments(text, opt.endIdx);
    }
    if (text[cur] === '{') {
      const g = extractGroup(text, cur);
      if (g) {
        markers.push({ offset: m.index, endOffset: g.endIdx, kind: 'section', title: cleanBeamerTitleText(g.content) });
        secRe.lastIndex = g.endIdx;
      }
    }
  }

  const appRe = /\\appendix\b/g;
  while ((m = appRe.exec(text)) !== null) {
    if (isInsideLineComment(text, m.index)) continue;
    markers.push({ offset: m.index, endOffset: m.index + m[0].length, kind: 'appendix' });
    break;
  }

  markers.sort((a, b) => a.offset - b.offset);
  return markers;
}

function parseAgainFrameAt(text: string, startOffset: number): { target: string; endOffset: number } | null {
  let cur = startOffset + '\\againframe'.length;
  for (let pass = 0; pass < 3; pass++) {
    cur = skipWsAndComments(text, cur);
    if (text[cur] === '<') {
      const ag = extractAngleGroup(text, cur);
      if (ag) { cur = ag.endIdx; continue; }
    }
    if (text[cur] === '[') {
      const bg = extractBracketGroup(text, cur);
      if (bg) { cur = bg.endIdx; continue; }
    }
    break;
  }
  cur = skipWsAndComments(text, cur);
  if (text[cur] !== '{') return null;
  const g = extractGroup(text, cur);
  if (!g) return null;
  return { target: cleanBeamerTitleText(g.content), endOffset: g.endIdx };
}

export function parseBeamerFrames(text: string): BeamerFrame[] {
  const frames: BeamerFrame[] = [];
  const labelTitleMap = new Map<string, string>();
  const markers = parseBeamerMarkers(text);
  const lineStarts = buildLineStarts(text);

  let markerCursor = 0;
  let curSectionTitle = '';
  let curIsBackup = false;
  const advanceContextTo = (off: number) => {
    while (markerCursor < markers.length && markers[markerCursor].offset <= off) {
      const mk = markers[markerCursor++];
      if (mk.kind === 'section') curSectionTitle = mk.title || '';
      else curIsBackup = true;
    }
    return { sectionTitle: curSectionTitle, isBackup: curIsBackup };
  };

  const tokenRe = /\\begin\s*\{frame\}|\\againframe(?=[\s<\[{])/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (isInsideLineComment(text, m.index)) continue;
    const ctx = advanceContextTo(m.index);

    if (m[0].startsWith('\\againframe')) {
      const ag = parseAgainFrameAt(text, m.index);
      if (!ag) continue;
      tokenRe.lastIndex = ag.endOffset;
      const target = ag.target;
      frames.push({
        index: frames.length + 1,
        title: `${L('再次显示：', 'Again: ')}${labelTitleMap.get(target) || target}`,
        subtitle: '',
        sectionTitle: ctx.sectionTitle,
        startOffset: m.index,
        endOffset: ag.endOffset,
        startLine: offsetToLine(lineStarts, m.index),
        endLine: offsetToLine(lineStarts, ag.endOffset),
        isCover: false,
        isBackup: ctx.isBackup,
        isAgainFrame: true,
        againTarget: target,
        frameLabel: '',
        hasExplicitLabel: false,
        estimatedSteps: 1,
        notes: [],
        rawSource: text.slice(m.index, ag.endOffset),
      });
      continue;
    }

    const endMatch = findMatchingEndFrame(text, m.index + m[0].length);
    if (!endMatch) break;
    const endOffset = endMatch.end;
    const raw = text.slice(m.index, endOffset);
    tokenRe.lastIndex = endOffset;

    const header = advanceFrameHeader(raw);
    let cur = header.cur;
    const frameLabel = header.frameLabel;
    let title = '';
    let subtitle = '';
    if (raw[cur] === '{') {
      const g1 = extractGroup(raw, cur);
      if (g1) {
        title = cleanBeamerTitleText(g1.content);
        cur = skipWsAndComments(raw, g1.endIdx);
        if (raw[cur] === '{') {
          const g2 = extractGroup(raw, cur);
          if (g2) subtitle = cleanBeamerTitleText(g2.content);
        }
      }
    }
    if (!title) {
      const ft = findUncommentedCommandGroup(raw, 'frametitle');
      if (ft) title = cleanBeamerTitleText(ft.content);
    }
    if (!subtitle) {
      const fst = findUncommentedCommandGroup(raw, 'framesubtitle');
      if (fst) subtitle = cleanBeamerTitleText(fst.content);
    }
    const isCover = /\\(?:titlepage|maketitle)\b/.test(raw);
    if (!title) title = isCover ? L('封面', 'Cover') : L(`无标题幻灯片 ${frames.length + 1}`, `Untitled Slide ${frames.length + 1}`);
    if (frameLabel) labelTitleMap.set(frameLabel, title);

    frames.push({
      index: frames.length + 1,
      title,
      subtitle,
      sectionTitle: ctx.sectionTitle,
      startOffset: m.index,
      endOffset,
      startLine: offsetToLine(lineStarts, m.index),
      endLine: offsetToLine(lineStarts, endOffset),
      isCover,
      isBackup: ctx.isBackup,
      isAgainFrame: false,
      isFragile: header.isFragile,
      frameLabel,
      hasExplicitLabel: Boolean(frameLabel) || /\\label\{[^}]+\}/.test(raw),
      estimatedSteps: estimateOverlaySteps(raw),
      notes: extractNotes(raw),
      rawSource: raw,
    });
  }

  // Second pass: resolve forward-referenced \againframe targets
  for (const f of frames) {
    if (f.isAgainFrame && f.againTarget && labelTitleMap.has(f.againTarget)) {
      f.title = `${L('再次显示：', 'Again: ')}${labelTitleMap.get(f.againTarget)}`;
    }
  }
  return frames;
}

function computeFrameBlockSpan(
  text: string,
  frame: BeamerFrame,
  minBound: number,
  maxBound: number,
): { start: number; end: number } {
  // Leading edge: include indentation on the frame's line if only whitespace precedes it,
  // plus immediately attached comment lines above (stopping at any blank line or minBound).
  let start = frame.startOffset;
  const ownLineStart = text.lastIndexOf('\n', start - 1) + 1;
  if (ownLineStart >= minBound && /^[ \t]*$/.test(text.slice(ownLineStart, start))) {
    start = ownLineStart;
    // Walk up contiguous pure-comment lines attached directly to this frame (no blank line gap)
    while (start > minBound) {
      const prevNl = start - 1;
      if (text[prevNl] !== '\n') break;
      const lineEnd = prevNl > 0 && text[prevNl - 1] === '\r' ? prevNl - 1 : prevNl;
      const prevLineStart = text.lastIndexOf('\n', lineEnd - 1) + 1;
      if (prevLineStart < minBound) break;
      const prevLine = text.slice(prevLineStart, lineEnd);
      if (/^[ \t]*%/.test(prevLine)) {
        start = prevLineStart;
      } else {
        break;
      }
    }
  }

  // Trailing edge: include trailing whitespace / inline % comment on the \end{frame} line (excluding newline)
  let end = frame.endOffset;
  const nextNl = text.indexOf('\n', end);
  const lineLimit = nextNl === -1 ? text.length : (nextNl > end && text[nextNl - 1] === '\r' ? nextNl - 1 : nextNl);
  const boundedLimit = Math.min(maxBound, lineLimit);
  const trailing = text.slice(end, boundedLimit);
  if (/^[ \t]*(?:%.*)?$/.test(trailing)) {
    end = boundedLimit;
  }

  return { start, end };
}

export function reorderBeamerFrameInSource(
  text: string,
  fromIdx: number,
  insertBeforeIdx: number,
): BeamerReorderResult {
  const frames = parseBeamerFrames(text);
  const noop = (reason: BeamerReorderResult['reason'], idx = fromIdx): BeamerReorderResult => ({
    ok: false,
    reason,
    text,
    newIndex: idx,
    changedFrom: 0,
    changedTo: 0,
    replacement: '',
  });

  if (fromIdx < 0 || fromIdx >= frames.length || insertBeforeIdx < 0 || insertBeforeIdx > frames.length) {
    return noop('invalid-index');
  }

  const toIdx = insertBeforeIdx > fromIdx ? insertBeforeIdx - 1 : insertBeforeIdx;
  if (toIdx < 0 || toIdx >= frames.length) return noop('invalid-index');
  if (toIdx === fromIdx) return noop('no-op', fromIdx);

  const srcFrame = frames[fromIdx];
  const dstFrame = frames[toIdx];
  if (srcFrame.isBackup !== dstFrame.isBackup) return noop('cross-appendix', fromIdx);
  if (srcFrame.sectionTitle !== dstFrame.sectionTitle) return noop('cross-section', fromIdx);

  const lo = Math.min(fromIdx, toIdx);
  const hi = Math.max(fromIdx, toIdx);
  const markers = parseBeamerMarkers(text);
  for (const mk of markers) {
    if (mk.offset > frames[lo].startOffset && mk.offset < frames[hi].endOffset) {
      return noop(mk.kind === 'appendix' ? 'cross-appendix' : 'cross-section', fromIdx);
    }
  }

  // Determine hard lower bound before frames[lo] (previous frame end, previous marker end, or \begin{document})
  let prevHardBound = 0;
  if (lo > 0) prevHardBound = Math.max(prevHardBound, frames[lo - 1].endOffset);
  for (const mk of markers) {
    if (mk.endOffset <= frames[lo].startOffset) prevHardBound = Math.max(prevHardBound, mk.endOffset);
  }
  const beginDoc = text.indexOf('\\begin{document}');
  if (beginDoc >= 0 && beginDoc + '\\begin{document}'.length <= frames[lo].startOffset) {
    prevHardBound = Math.max(prevHardBound, beginDoc + '\\begin{document}'.length);
  }

  const spans: { start: number; end: number }[] = [];
  for (let k = lo; k <= hi; k++) {
    const lowerBound = k === lo ? prevHardBound : spans[spans.length - 1].end;
    const upperBound = k < hi ? frames[k + 1].startOffset : text.length;
    spans.push(computeFrameBlockSpan(text, frames[k], lowerBound, upperBound));
  }

  const blocks = spans.map((sp) => text.slice(sp.start, sp.end));
  const seps: string[] = [];
  for (let i = 0; i < spans.length - 1; i++) {
    seps.push(text.slice(spans[i].end, spans[i + 1].start));
  }

  const permuted = [...blocks];
  const [moved] = permuted.splice(fromIdx - lo, 1);
  permuted.splice(toIdx - lo, 0, moved);

  let replacement = permuted[0];
  for (let i = 0; i < seps.length; i++) {
    replacement += seps[i] + permuted[i + 1];
  }

  const changedFrom = spans[0].start;
  const changedTo = spans[spans.length - 1].end;
  const nextText = text.slice(0, changedFrom) + replacement + text.slice(changedTo);
  return {
    ok: true,
    text: nextText,
    newIndex: toIdx,
    changedFrom,
    changedTo,
    replacement,
  };
}

export function moveBeamerFrameInSource(text: string, idx: number, delta: -1 | 1): BeamerReorderResult {
  return reorderBeamerFrameInSource(text, idx, delta > 0 ? idx + 2 : idx - 1);
}

export function extractBeamerDocMeta(text: string): BeamerDocMeta {
  const preEnd = text.indexOf('\\begin{document}');
  const pre = preEnd > 0 ? text.slice(0, preEnd) : text.slice(0, 4096);
  const get = (cmd: string) => {
    const m = new RegExp(`\\\\${cmd}(?:\\[[^\\]]*\\])?\\{`).exec(pre);
    return m ? extractGroup(pre, m.index + m[0].length - 1)?.content.trim() || '' : '';
  };
  return {
    title: get('title'),
    subtitle: get('subtitle'),
    author: get('author'),
    institute: get('institute'),
    date: get('date'),
    theme: get('usetheme') || 'default',
    colorTheme: get('usecolortheme') || 'default',
    fontTheme: get('usefonttheme') || 'default',
    aspectRatio: /\\documentclass\[[^\]]*aspectratio\s*=\s*(\d+)/.exec(pre)?.[1] || '169',
  };
}

export function applyBeamerDocMeta(text: string, meta: BeamerDocMeta): string {
  const preEnd = text.indexOf('\\begin{document}');
  if (preEnd < 0) return text;
  let pre = text.slice(0, preEnd);
  const upsert = (cmd: string, val: string) => {
    const m = new RegExp(`(\\\\${cmd}(\\[[^\\]]*\\])?)\\{`).exec(pre);
    if (m) {
      const open = m.index + m[0].length - 1;
      const g = extractGroup(pre, open);
      if (g) {
        pre = pre.slice(0, open + 1) + val + pre.slice(g.endIdx - 1);
        return;
      }
    }
    if (val.trim()) pre = pre.trimEnd() + `\n\\${cmd}{${val}}\n`;
  };
  upsert('title', meta.title);
  if (meta.subtitle || pre.includes('\\subtitle')) upsert('subtitle', meta.subtitle);
  upsert('author', meta.author);
  if (meta.institute || pre.includes('\\institute')) upsert('institute', meta.institute);
  upsert('date', meta.date);
  if (meta.theme && meta.theme !== 'default') upsert('usetheme', meta.theme);
  if (meta.colorTheme && meta.colorTheme !== 'default') upsert('usecolortheme', meta.colorTheme);
  if (meta.fontTheme && meta.fontTheme !== 'default') upsert('usefonttheme', meta.fontTheme);
  pre = pre.replace(/\\documentclass(?:\[([^\]]*)\])?(\{(?:ctex)?beamer\})/, (_f, opts, cls) => {
    const list = (opts || '').split(',').map((s: string) => s.trim()).filter((s: string) => s && !/^aspectratio\s*=/.test(s));
    if (meta.aspectRatio) list.push(`aspectratio=${meta.aspectRatio}`);
    return `\\documentclass[${list.join(',')}]${cls}`;
  });
  return pre + text.slice(preEnd);
}

export function updateFrameTitleInSource(frameSrc: string, newTitle: string): string {
  const ft = findUncommentedCommandGroup(frameSrc, 'frametitle');
  if (ft) {
    return frameSrc.slice(0, ft.openBrace + 1) + newTitle + frameSrc.slice(ft.endIdx - 1);
  }
  const { cur } = advanceFrameHeader(frameSrc);
  if (frameSrc[cur] === '{') {
    const g = extractGroup(frameSrc, cur);
    if (g) return frameSrc.slice(0, cur + 1) + newTitle + frameSrc.slice(g.endIdx - 1);
  }
  return frameSrc.slice(0, cur) + `{${newTitle}}` + frameSrc.slice(cur);
}

export function updateFrameNotesInSource(frameSrc: string, notesText: string): string {
  let cleaned = frameSrc;
  const spans: [number, number][] = [];
  const re = /\n?[ \t]*\\note(?:\[[^\]]*\])?(?:<[^>]*>)?\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    if (isInsideLineComment(cleaned, m.index + (m[0].startsWith('\n') ? 1 : 0))) continue;
    const g = extractGroup(cleaned, m.index + m[0].length - 1);
    if (g) {
      spans.push([m.index, g.endIdx]);
      re.lastIndex = g.endIdx;
    }
  }
  for (let i = spans.length - 1; i >= 0; i--) cleaned = cleaned.slice(0, spans[i][0]) + cleaned.slice(spans[i][1]);
  const paras = notesText.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const endIdx = cleaned.lastIndexOf('\\end{frame}');
  return (!paras.length || endIdx < 0)
    ? cleaned
    : cleaned.slice(0, endIdx) + paras.map((p) => `  \\note{${p}}`).join('\n') + '\n' + cleaned.slice(endIdx);
}
