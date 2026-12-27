import { getCurrentLang, t } from '../../ui/i18n';
import { maskTex } from '../paperMap/texScan';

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
  unresolvedFrameLabel?: boolean;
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
  reason?: 'invalid-index' | 'no-op' | 'cross-section' | 'cross-appendix' | 'unsupported';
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


export function getBuiltinBeamerLayouts(): BeamerLayoutCard[] {
  const isEn = getCurrentLang() === 'en';
  return [
    { id: 'bullets', name: t('beamer.bulletPoints'), schematic: '▪ ────\n▪ ────\n▪ ────', template: (isEn ? "\\begin{frame}{New Slide}\n  \\begin{itemize}\n    \\item First point\n    \\item Second point\n    \\item Third point\n  \\end{itemize}\n\\end{frame}\n" : "\\begin{frame}{新幻灯片}\n  \\begin{itemize}\n    \\item 要点一\n    \\item 要点二\n    \\item 要点三\n  \\end{itemize}\n\\end{frame}\n") },
    { id: 'columns', name: t('beamer.twoColumns'), schematic: '┌──┐ ┌──┐\n│  │ │  │\n└──┘ └──┘', template: (isEn ? "\\begin{frame}{Comparison}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      Left column\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      Right column\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n" : "\\begin{frame}{双栏对比}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      左侧内容\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      右侧内容\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n") },
    { id: 'figure', name: t('beamer.figureNotes'), schematic: t('beamer.fg'), template: (isEn ? "\\begin{frame}{Figure Overview}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{Figure area}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item Key observation\n        \\item Takeaway\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n" : "\\begin{frame}{图文说明}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{图示区域}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item 核心现象\n        \\item 结论解读\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n") },
    { id: 'formula', name: t('beamer.keyEquation'), schematic: '  f(x)=…\n ────────', template: (isEn ? "\\begin{frame}{Main Identity}\n  The key determinant identity reads:\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n" : "\\begin{frame}{核心推导}\n  主要恒等式如下：\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n") },
    {
      id: 'theorem',
      name: t('beamer.theoremBox'),
      schematic: t('beamer.thm'),
      template: isEn
        ? '\\begin{frame}{Main Theorem}\n  \\begin{theorem}[Spectral Bound]\n    Under regularity conditions, the estimator achieves uniform convergence.\n  \\end{theorem}\n\\end{frame}'
        : '\\begin{frame}{主要定理}\n  \\begin{theorem}[核心估计]\n    在适当正则条件下，估计量满足一致收敛界。\n  \\end{theorem}\n\\end{frame}',
    },
    {
      id: 'example',
      name: t('beamer.exampleCard'),
      schematic: t('beamer.ex'),
      template: isEn
        ? '\\begin{frame}{Numerical Example}\n  \\begin{example}\n    For $n = 1000, c = 3$, the spectral gap exhibits sharp separation.\n  \\end{example}\n\\end{frame}'
        : '\\begin{frame}{数值示例}\n  \\begin{example}\n    给定参数 $n = 1000, c = 3$，谱间隙呈现显著分离。\n  \\end{example}\n\\end{frame}',
    },
  ];
}
export const BUILTIN_BEAMER_LAYOUTS: BeamerLayoutCard[] = getBuiltinBeamerLayouts();

// Keep source offsets (including CRLF and UTF-16 pairs) intact while looking
// for structural commands. Never edit a note or an item shown as source code.
export const maskBeamerLiterals = maskTex;

export const isBeamerDocument = (text: string) => {
  const first = /\{(?:ctex)?beamer\}/.exec(text);
  if (!first) return false;
  const end = first.index + first[0].length;
  if (deckClass(maskBeamerLiterals(text.slice(0, end)))) return true;
  return text.indexOf('\\documentclass', end) >= 0 && !!deckClass(maskBeamerLiterals(text));
};


// Use the page ranges written by Beamer itself. A partial, stale or multi-file
// index must not displace all subsequent frames by one page.
export function verifiedFramePages(auxTexts: string[], count: number, pages: number): number[][] | null {
  if (!count || !pages) return null;
  const result: number[][] = [];
  let next = 1;
  for (const aux of auxTexts) {
    for (const m of aux.matchAll(/\\beamer@framepages\s*\{(\d+)\}\s*\{(\d+)\}/g)) {
      const start = Number(m[1]), end = Number(m[2]);
      if (start !== next || end < start || end > pages || result.length >= count) return null;
      result.push(Array.from({ length: end - start + 1 }, (_, i) => start + i));
      next = end + 1;
    }
  }
  return result.length === count && next === pages + 1 ? result : null;
}

export function hasBalancedBraces(s: string): boolean {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%') {
      i = s.indexOf('\n', i + 1);
      if (i === -1) return false;
      continue;
    }
    if (s[i] === '\\') { if (++i === s.length) return false; continue; }
    if (s[i] === '{') d++; else if (s[i] === '}' && --d < 0) return false;
  }
  return d === 0;
}

function isEscaped(text: string, idx: number): boolean {
  let bs = 0;
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) bs++;
  return (bs & 1) === 1;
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

export function extractBracketGroup(text: string, openIdx: number): { content: string; endIdx: number } | null {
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
  return stripCommentsFromOptions(raw).replace(/\s+/g, ' ').trim();
}


function stripCommentsFromOptions(optText: string): string {
  if (!optText.includes('%')) return optText;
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

// Split only top-level options. Nested bodies (including comma-separated
// key lists and grouped right brackets) have independent meanings.
function optionParts(contents: string): { at: number; text: string }[] | null {
  const parts: { at: number; text: string }[] = [];
  let at = 0;
  for (let i = 0; i <= contents.length; ++i) {
    if (contents[i] === '\\') { i++; continue; }
    if (contents[i] === '{' || contents[i] === '[') {
      const group = extractGroup(contents, i) ?? extractBracketGroup(contents, i);
      if (!group) return null;
      i = group.endIdx - 1;
    } else if (contents[i] === '}' || contents[i] === ']') return null;
    else if (i === contents.length || contents[i] === ',') {
      parts.push({ at, text: contents.slice(at, i) });
      at = i + 1;
    }
  }
  return parts;
}

function advanceFrameHeader(raw: string) {
  const openMatch = /^\\(?:begin\s*\{frame\}|frame\b)/.exec(raw);
  let cur = openMatch?.[0].length ?? 0, frameLabel = '';
  let isFragile = false, hasLabel = false, invalid = !openMatch;
  for (let pass = 0; pass < 4; pass++) {
    cur = skipWsAndComments(raw, cur);
    if (raw[cur] === '<') {
      const ag = extractAngleGroup(raw, cur);
      if (ag) { cur = ag.endIdx; continue; }
      invalid = true;
    }
    if (raw[cur] === '[') {
      const bg = extractBracketGroup(raw, cur);
      if (!bg) { invalid = true; break; }
      const options = stripCommentsFromOptions(bg.content);
      if (!options.trim().startsWith('<')) {
        const parts = optionParts(options);
        if (!parts) invalid = true;
        for (const { text } of parts ?? []) {
          if (/^\s*fragile(?:\s|=|$)/.test(text)) isFragile = true;
          const key = /^\s*label\s*=\s*/.exec(text);
          if (!key) continue;
          const value = text.slice(key[0].length).trim();
          const group = extractGroup(value, 0);
          const name = group?.endIdx === value.length ? group.content.trim() : value;
          frameLabel = !hasLabel && name && !/[\\{}#%]/.test(name) ? name : '';
          hasLabel = true;
        }
      }
      cur = bg.endIdx;
      continue;
    }
    break;
  }
  cur = skipWsAndComments(raw, cur);
  return { cur, frameLabel, isFragile, hasLabel, invalid: invalid || raw[cur] === '[' || raw[cur] === '<' };
}


// Only called with the offset-preserving mask. Stop before a second frame or
// document boundary instead of absorbing a neighbour after a missing closer.
function findMatchingEndFrame(safe: string, bodyStart: number): { start: number; end: number } | null {
  const re = /\\(begin|end)\s*\{(frame|document)\}/g;
  re.lastIndex = bodyStart;
  let m;
  while ((m = re.exec(safe))) {
    if (isEscaped(safe, m.index)) continue;
    return m[1] === 'end' && m[2] === 'frame' ? { start: m.index, end: re.lastIndex } : null;
  }
  return null;
}

interface FieldSpan { start: number; open: number; end: number; text: string }

// Keep the raw value, including inline commands. The mask is used solely
// for offsets, so markup such as \verb never turns into spaces on write.
function commandFields(raw: string, safe: string, command: string) {
  const spans: FieldSpan[] = [];
  const re = new RegExp(`\\\\${command}(?![a-zA-Z@])`, 'g');
  let m, ambiguous = false;
  while ((m = re.exec(safe))) {
    if (isEscaped(safe, m.index)) continue;
    let open = skipWsAndComments(safe, re.lastIndex);
    for (let pass = 0; pass < 2; pass++) {
      const option = extractBracketGroup(safe, open) || extractAngleGroup(safe, open);
      if (!option) break;
      open = skipWsAndComments(safe, option.endIdx);
    }
    const value = extractGroup(safe, open);
    if (!value) { ambiguous = true; continue; }
    const end = value.endIdx;
    const text = raw.slice(open + 1, end - 1);
    // A field hidden inside another one cannot safely be edited independently.
    if (value.content.includes('\\' + command)) ambiguous = true;
    spans.push({ start: m.index, open, end, text });
    re.lastIndex = end;
  }
  return { spans, ambiguous };
}

function findUncommentedCommandGroup(safe: string, cmdName: string) {
  if (!safe.includes('\\' + cmdName)) return;
  const field = commandFields(safe, safe, cmdName).spans[0];
  return field ? { content: field.text } : undefined;
}

function noteSpans(src: string, safe: string) {
  return commandFields(src, safe, 'note').spans.map(n => n.text.trim());
}


// Display hint only. Reuse the existing mask, avoid splitting the frame
// into lines or scanning its comments again for every keystroke.
function estimateOverlaySteps(safe: string): number {
  let steps = 1, relative = 1, m;
  const marks = /\\pause\b|<(\+|-?\d+)(?:-(\d*))?(?:,([0-9,-]+))?>/g;
  while (steps < 40 && (m = marks.exec(safe))) {
    if (m[0][0] === '\\') { steps++; relative++; continue; }
    if (m[1] === '+') { steps = Math.max(steps, relative++); continue; }
    steps = Math.max(steps, Math.abs(Number(m[1])), Number(m[2] || 0));
    if (m[3]) for (const value of m[3].match(/\d+/g) ?? []) steps = Math.max(steps, Number(value));
  }
  return Math.min(40, steps);
}


function parseBeamerMarkers(text: string): BeamerMarker[] {
  const markers: BeamerMarker[] = [];
  const secRe = /\\section\*?(?=[\s\[{])/g;
  let m: RegExpExecArray | null;
  while ((m = secRe.exec(text)) !== null) {
    if (isEscaped(text, m.index)) continue;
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
    if (isEscaped(text, m.index)) continue;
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
  const safe = maskBeamerLiterals(text);
  return scanFrames(text, safe, parseBeamerMarkers(safe));
}

function scanFrames(text: string, safe: string, markers: BeamerMarker[]): BeamerFrame[] {
  const frames: BeamerFrame[] = [];
  const labelTitleMap = new Map<string, string>();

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

  const tokenRe = /\\begin\s*\{frame\}|\\(?:again)?frame(?=[\s<\[{%])|\\end\s*\{document\}/g;
  tokenRe.lastIndex = Math.max(0, documentStartMasked(safe));
  while (markerCursor < markers.length && markers[markerCursor].offset < tokenRe.lastIndex) markerCursor++;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(safe)) !== null) {
    if (isEscaped(safe, m.index)) continue;
    if (m[0].startsWith('\\end')) break;
    const ctx = advanceContextTo(m.index);

    if (m[0].startsWith('\\againframe')) {
      const ag = parseAgainFrameAt(text, m.index);
      if (!ag) continue;
      tokenRe.lastIndex = ag.endOffset;
      const target = ag.target;
      frames.push({
        index: frames.length + 1,
        title: `${t('beamer.again')}${labelTitleMap.get(target) || target}`,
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

    // In command form the first group is the entire slide body, not its title.
    const command = m[0] === '\\frame';
    const endMatch = command
      ? extractGroup(safe, m.index + advanceFrameHeader(safe.slice(m.index)).cur)
      : findMatchingEndFrame(safe, tokenRe.lastIndex);
    if (!endMatch) {
      if (command) continue;
      break;
    }
    const endOffset = 'endIdx' in endMatch ? endMatch.endIdx : endMatch.end;
    const raw = text.slice(m.index, endOffset);
    tokenRe.lastIndex = endOffset;

    const visible = safe.slice(m.index, endOffset);
    const header = advanceFrameHeader(raw);
    let cur = header.cur;
    const frameLabel = header.frameLabel;
    let title = '';
    let subtitle = '';
    if (!command && raw[cur] === '{') {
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
      const ft = findUncommentedCommandGroup(visible, 'frametitle');
      if (ft) title = cleanBeamerTitleText(ft.content);
    }
    if (!subtitle) {
      const fst = findUncommentedCommandGroup(visible, 'framesubtitle');
      if (fst) subtitle = cleanBeamerTitleText(fst.content);
    }
    const isCover = /\\(?:titlepage|maketitle)\b/.test(visible);
    if (!title) title = isCover ? t('beamer.cover') : t('beamer.untitledSlide', { v0: frames.length + 1 });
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
      unresolvedFrameLabel: header.invalid || header.hasLabel && !frameLabel,
      hasExplicitLabel: header.hasLabel || header.invalid || /\\(?:label|hypertarget|bibitem)(?![a-zA-Z@])/.test(visible),
      estimatedSteps: estimateOverlaySteps(visible),
      notes: visible.includes('\\note') ? noteSpans(raw, visible) : [],
      rawSource: raw,
    });
  }

  // Second pass: resolve forward-referenced \againframe targets
  for (const f of frames) {
    if (f.isAgainFrame && f.againTarget && labelTitleMap.has(f.againTarget)) {
      f.title = `${t('beamer.again')}${labelTitleMap.get(f.againTarget)}`;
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

// A free-standing note immediately after a frame belongs to the preceding
// slide. Moving or removing only that frame would orphan the note.
export function hasExternalNote(src: string, frames: BeamerFrame[], index: number): boolean {
  const start = frames[index]?.endOffset;
  if (start === undefined) return false;
  const at = skipWsAndComments(src, start);
  return at < (frames[index + 1]?.startOffset ?? src.length) && src.startsWith('\\note', at) &&
    !/[a-zA-Z@]/.test(src[at + 5] ?? '');
}

export function reorderBeamerFrameInSource(
  text: string,
  fromIdx: number,
  insertBeforeIdx: number,
): BeamerReorderResult {
  const safe = maskBeamerLiterals(text);
  const markers = parseBeamerMarkers(safe);
  const frames = scanFrames(text, safe, markers);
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
    const divider = text.slice(spans[i].end, spans[i + 1].start);
    if (skipWsAndComments(divider, 0) !== divider.length) return noop('unsupported');
    seps.push(divider);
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
  if (hasExternalNote(text, frames, hi)) return noop('unsupported');
  const expected = frames.slice(lo, hi + 1);
  expected.splice(toIdx - lo, 0, ...expected.splice(fromIdx - lo, 1));
  // Replaying a slide before the original labelled frame breaks Beamer.
  if (expected.some(f => f.againTarget)) {
    const labels = new Map(expected.map((frame, i) => [frame.frameLabel, i]));
    const unresolved = expected.some(f => f.unresolvedFrameLabel);
    if (expected.some((frame, i) => frame.againTarget && (unresolved ||
        (labels.get(frame.againTarget) ?? -1) > i || /[\\{}#%]/.test(frame.againTarget)))) return noop('unsupported');
  }

  const check = parseBeamerFrames(replacement);
  if (check.length !== expected.length || check.some((f, i) => f.rawSource !== expected[i].rawSource)) return noop('unsupported');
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

function documentStartMasked(safe: string): number {
  const begin = /\\begin\s*\{document\}/g;
  let m;
  while ((m = begin.exec(safe))) if (!isEscaped(safe, m.index)) return m.index;
  return -1;
}

export function documentStart(text: string): number {
  return documentStartMasked(maskBeamerLiterals(text));
}

// Class options may span multiple lines and contain grouped brackets.
// Select only a literal, top-level aspectratio and keep its spacing.
function deckClass(safe: string) {
  const re = /\\documentclass(?![a-zA-Z@])/g;
  let m;
  while ((m = re.exec(safe))) {
    if (isEscaped(safe, m.index)) continue;
    const start = skipWsAndComments(safe, re.lastIndex);
    const opt = extractBracketGroup(safe, start);
    const cls = extractGroup(safe, skipWsAndComments(safe, opt?.endIdx ?? start));
    if (!cls || !/^(?:ctex)?beamer$/.test(cls.content.trim())) continue;
    let ratio: { at: number; value: string } | undefined;
    let ambiguous = false;
    if (opt) {
      const parts = optionParts(opt.content);
      if (!parts) ambiguous = true;
      for (const { text, at } of parts ?? []) {
        if (!/^\s*aspectratio\b/.test(text)) continue;
        const match = /^(\s*aspectratio\s*=\s*)(\d+)\s*$/.exec(text);
        if (!match || ratio) ambiguous = true;
        else ratio = { at: start + 1 + at + match[1].length, value: match[2] };
      }
    }

    return { opt, ratio, ambiguous, commandEnd: re.lastIndex };
  }
  return null;
}

const fields = {
  title: 'title', subtitle: 'subtitle', author: 'author', institute: 'institute', date: 'date',
  theme: 'usetheme', colorTheme: 'usecolortheme', fontTheme: 'usefonttheme',
} as const;
type MetaField = keyof typeof fields;
type Edit = { from: number; to: number; value: string };
function inspectMeta(text: string) {
  const safe = maskBeamerLiterals(text);
  const end = documentStartMasked(safe);
  const pre = safe.slice(0, end >= 0 ? end : safe.length);
  const cls = deckClass(pre);
  const groups = new Map<MetaField, ReturnType<typeof commandFields>>();
  const meta = { aspectRatio: cls?.ratio?.value ?? '43' } as BeamerDocMeta;
  for (const k of Object.keys(fields) as MetaField[]) {
    const result = commandFields(text, pre, fields[k]);
    groups.set(k, result);
    meta[k] = result.spans[0]?.text.trim() || (fields[k].startsWith('use') ? 'default' : '');
  }
  return { end, pre, cls, groups, meta };
}

export function extractBeamerDocMeta(text: string): BeamerDocMeta {
  return inspectMeta(text).meta;
}

// The shared mask already removed literal true/false branches. Never
// guess the active arm of a remaining conditional when writing back.
export function dynamicBeamerCode(masked: string): boolean {
  return /\\(?:if(?!f\b)[a-zA-Z@]*|catcode|csname|expandafter)(?![a-zA-Z@])/.test(masked);
}

function conditionalField(masked: string, at: number) {
  let depth = 0;
  for (const match of masked.slice(0, at).matchAll(/\\(if(?!f\b)[a-zA-Z@]*|fi)(?![a-zA-Z@])/g)) {
    if (match[1] === 'fi') depth = Math.max(0, depth - 1);
    else depth++;
  }
  return depth !== 0;
}

function structuralValue(value: string) {
  return /\\(?:begin|end)\s*\{(?:document|frame)\}|\\(?:frame(?:title|subtitle)?|againframe|note|label|catcode|documentclass)(?![a-zA-Z@])/.test(value);
}

function editField(span: FieldSpan, value: string): Edit | null {
  // Deleting a comment through a single-line UI would also change the
  // meaning of the next line. Require the explicit source editor instead.
  if (!hasBalancedBraces(value) || structuralValue(value) || structuralValue(span.text)) return null;
  const comments = (s: string) => s.split(/\r?\n/).map(line => {
    const at = line.search(/(?<!\\)(?:\\\\)*%/);
    return at < 0 ? '' : line.slice(line.indexOf('%', at));
  }).filter(Boolean);
  if (span.text.includes('%') && comments(span.text).join('\n') !== comments(value).join('\n')) return null;
  const from = span.open + 1 + span.text.length - span.text.trimStart().length;
  return { from, to: from + span.text.trim().length, value };
}

function applyEdits(src: string, edits: Edit[]) {
  let out = src, limit = src.length;
  for (const change of edits.sort((a, b) => b.from - a.from)) {
    if (change.to > limit || change.from > change.to) return src;
    out = out.slice(0, change.from) + change.value + out.slice(change.to);
    limit = change.from;
  }
  return out;
}

export function applyBeamerDocMeta(text: string, meta: BeamerDocMeta): string {
  const { end, pre, cls, groups, meta: original } = inspectMeta(text);
  // No preamble in a child file: never silently add a second one.
  if (end < 0 || !cls || /\\catcode\b/.test(pre)) return text;
  const edits: Edit[] = [];
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const append: string[] = [];
  for (const [key, { spans, ambiguous }] of groups) {
    const value = meta[key];
    if (original[key] === value) continue;
    if (ambiguous || spans.length > 1 || !hasBalancedBraces(value) || structuralValue(value) ||
        /\\(?:title|author|subtitle|institute|date|use(?:color|font)?theme|documentclass|begin|end)(?![a-zA-Z@])/.test(value)) return text;
    const span = spans[0];
    if (!span) {
      if (value.trim()) append.push(`\\${fields[key]}{${value}}${eol}`);
    } else {
      // A title hidden in \AtBeginDocument or a grouped variant has
      // different semantics from the visible, unscoped deck setting.
      if (!hasBalancedBraces(pre.slice(0, span.start)) || conditionalField(pre, span.start)) return text;
      const patch = editField(span, value);
      if (!patch) return text;
      edits.push(patch);
    }
  }
  if (append.length) edits.push({ from: end, to: end, value: (pre.endsWith('\n') ? '' : eol) + append.join('') });
  if (meta.aspectRatio !== original.aspectRatio) {
    if (cls.ambiguous || conditionalField(pre, cls.commandEnd) || !/^\d+$/.test(meta.aspectRatio)) return text;
    const opt = cls.opt, ratio = cls.ratio;
    const pos = ratio?.at ?? (opt ? opt.endIdx - 1 : cls.commandEnd);
    const setting = `aspectratio=${meta.aspectRatio}`;
    edits.push({
      from: pos, to: pos + (ratio?.value.length ?? 0),
      value: ratio ? meta.aspectRatio : opt ? (opt.content.trim() && !opt.content.trim().endsWith(',') ? ',' : '') + setting : `[${setting}]`,
    });
  }
  if (!edits.length) return text;
  const edited = applyEdits(text, edits);
  const after = inspectMeta(edited);
  if (after.end < 0 || edited.slice(after.end) !== text.slice(end)) return text;
  for (const key of Object.keys(meta) as (keyof BeamerDocMeta)[]) {
    if (after.meta[key] !== meta[key].trim()) return text;
  }
  return edited;
}

function frameTitle(src: string) {
  const safe = maskBeamerLiterals(src);
  const { cur } = advanceFrameHeader(src);
  const command = src.startsWith('\\frame');
  const result = commandFields(src, safe, 'frametitle');
  if (!command && src[cur] === '{') {
    const g = extractGroup(safe, cur);
    if (g) result.spans.unshift({ start: cur, open: cur, end: g.endIdx, text: src.slice(cur + 1, g.endIdx - 1) });
    else result.ambiguous = true;
  }
  if (dynamicBeamerCode(safe)) result.ambiguous = true;
  return { ...result, command, cur };
}

export function editableFrameTitle(frameSrc: string): string {
  return frameTitle(frameSrc).spans[0]?.text || '';
}

export function singleFrame(src: string): boolean {
  if (advanceFrameHeader(src).invalid || !hasBalancedBraces(maskBeamerLiterals(src))) return false;
  const frames = parseBeamerFrames(src);
  return frames.length === 1 && !frames[0].isAgainFrame && frames[0].rawSource === src;
}

export function updateFrameTitleInSource(frameSrc: string, newTitle: string): string {
  const { spans, ambiguous, command, cur } = frameTitle(frameSrc);
  if (ambiguous || spans.length > 1 || newTitle === (spans[0]?.text ?? '') ||
      !hasBalancedBraces(newTitle) || structuralValue(newTitle) || !singleFrame(frameSrc)) return frameSrc;
  const g = spans[0];
  let after = frameSrc;
  if (g) {
    if (newTitle.trim() === g.text.trim()) return frameSrc;
    const patch = editField(g, newTitle.trim());
    if (!patch) return frameSrc;
    after = applyEdits(frameSrc, [patch]);
  } else if (newTitle.trim()) {
    if (command && frameSrc[cur] !== '{') return frameSrc;
    const pos = cur + Number(command);
    after = frameSrc.slice(0, pos) + (command ? '\\frametitle' : '') + `{${newTitle}}` + frameSrc.slice(pos);
  }
  if (!singleFrame(after)) return frameSrc;
  const checked = frameTitle(after);
  return !checked.ambiguous && checked.spans.length === 1 && checked.spans[0].text.trim() === newTitle.trim() ? after : frameSrc;
}

export function updateFrameNotesInSource(frameSrc: string, notesText: string): string {
  const safe = maskBeamerLiterals(frameSrc);
  if (dynamicBeamerCode(safe)) return frameSrc;
  const { spans, ambiguous } = commandFields(frameSrc, safe, 'note');
  const eol = frameSrc.includes('\r\n') ? '\r\n' : '\n';
  const text = notesText.replace(/\r?\n/g, eol).trim();
  const previous = spans.map(s => s.text.trim());
  if (previous.join(eol + eol).trim() === text || ambiguous || !singleFrame(frameSrc)) return frameSrc;
  let out: string;
  if (!spans.length) {
    const end = frameSrc.startsWith('\\frame') ? /\}\s*$/.exec(frameSrc) : /\\end\s*\{frame\}\s*$/.exec(frameSrc);
    if (!text || !end || !hasBalancedBraces(text) || structuralValue(text)) return frameSrc;
    out = frameSrc.slice(0, end.index) + `  \\note{${text}}${eol}` + frameSrc.slice(end.index);
  } else {
    const separator = /\r?\n(?:[ \t]*\r?\n)+/;
    if (spans.length > 1 && previous.some(x => !x || separator.test(x))) return frameSrc;
    const parts = spans.length === 1 ? [text] : text.split(separator);
    if (parts.length !== spans.length) return frameSrc;
    const edits: Edit[] = [];
    for (let i = 0; i < parts.length; ++i) {
      if (previous[i] === parts[i].trim()) continue;
      const edit = editField(spans[i], parts[i].trim());
      if (!edit) return frameSrc;
      edits.push(edit);
    }
    out = applyEdits(frameSrc, edits);
  }
  if (!singleFrame(out)) return frameSrc;
  const check = commandFields(out, maskBeamerLiterals(out), 'note');
  if (check.ambiguous || check.spans.length !== Math.max(1, spans.length)) return frameSrc;
  return check.spans.map(s => s.text.trim()).join(eol + eol) === text ? out : frameSrc;
}
