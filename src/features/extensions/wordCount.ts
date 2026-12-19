import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, t, tr } from '../../ui/i18n';

export interface WordCountBucket {
  words: number;
  cjkChars: number;
  totalUnits: number;
}

export interface WordCountMath {
  inline: number;
  display: number;
  total: number;
}

export interface WordCountSection {
  title: string;
  words: number;
  cjkChars: number;
  totalUnits: number;
  prose: WordCountBucket;
  captions: WordCountBucket;
  math: WordCountMath;
}

export interface WordCountSummary {
  words: number;
  cjkChars: number;
  totalUnits: number;
  prose: WordCountBucket;
  captions: WordCountBucket;
  math: WordCountMath;
  sections: WordCountSection[];
}

// ASCII classification tables for single-branch hot-loop dispatch:
// ASCII_MAIN: 0 = inert space/punct, 1 = alnum word start, 2 = '\', 3 = '$', 4 = '%', 5 = '{', 6 = '}', 7 = '\n'
const ASCII_MAIN = new Uint8Array(128);
// ASCII_WORD: 0 = word terminator, 1 = alnum body, 2 = possible joiner (-, ', ., \)
const ASCII_WORD = new Uint8Array(128);
// ASCII_LETTER_AT: 1 = A-Z, a-z, @
const ASCII_LETTER_AT = new Uint8Array(128);

for (let c = 65; c <= 90; c++) { ASCII_MAIN[c] = 1; ASCII_WORD[c] = 1; ASCII_LETTER_AT[c] = 1; }
for (let c = 97; c <= 122; c++) { ASCII_MAIN[c] = 1; ASCII_WORD[c] = 1; ASCII_LETTER_AT[c] = 1; }
for (let c = 48; c <= 57; c++) { ASCII_MAIN[c] = 1; ASCII_WORD[c] = 1; }
ASCII_LETTER_AT[64] = 1; // @
ASCII_MAIN[92] = 2;  // \
ASCII_MAIN[36] = 3;  // $
ASCII_MAIN[37] = 4;  // %
ASCII_MAIN[123] = 5; // {
ASCII_MAIN[125] = 6; // }
ASCII_MAIN[10] = 7;  // \n
ASCII_WORD[45] = 2;  // -
ASCII_WORD[39] = 2;  // '
ASCII_WORD[46] = 2;  // .
ASCII_WORD[92] = 2;  // \

const enum EnvOp {
  Skip = 1,
  DisplayMath = 2,
  InlineMath = 3,
  OptArg = 4,
  Tabular = 5,
  TabularStar = 6,
  BoxWidth = 7,
  WrapFloat = 8,
  OneBrace = 9,
}

const ENV_MAP = new Map<string, EnvOp>([
  ['verbatim', EnvOp.Skip], ['verbatim*', EnvOp.Skip],
  ['Verbatim', EnvOp.Skip], ['Verbatim*', EnvOp.Skip],
  ['BVerbatim', EnvOp.Skip], ['BVerbatim*', EnvOp.Skip],
  ['LVerbatim', EnvOp.Skip], ['LVerbatim*', EnvOp.Skip],
  ['lstlisting', EnvOp.Skip], ['minted', EnvOp.Skip],
  ['comment', EnvOp.Skip], ['tikzpicture', EnvOp.Skip], ['pgfpicture', EnvOp.Skip],
  ['filecontents', EnvOp.Skip], ['filecontents*', EnvOp.Skip],
  ['equation', EnvOp.DisplayMath], ['equation*', EnvOp.DisplayMath],
  ['align', EnvOp.DisplayMath], ['align*', EnvOp.DisplayMath],
  ['gather', EnvOp.DisplayMath], ['gather*', EnvOp.DisplayMath],
  ['multline', EnvOp.DisplayMath], ['multline*', EnvOp.DisplayMath],
  ['alignat', EnvOp.DisplayMath], ['alignat*', EnvOp.DisplayMath],
  ['flalign', EnvOp.DisplayMath], ['flalign*', EnvOp.DisplayMath],
  ['eqnarray', EnvOp.DisplayMath], ['eqnarray*', EnvOp.DisplayMath],
  ['displaymath', EnvOp.DisplayMath], ['dmath', EnvOp.DisplayMath], ['dmath*', EnvOp.DisplayMath],
  ['math', EnvOp.InlineMath],
  ['figure', EnvOp.OptArg], ['figure*', EnvOp.OptArg],
  ['table', EnvOp.OptArg], ['table*', EnvOp.OptArg],
  ['algorithm', EnvOp.OptArg], ['algorithm*', EnvOp.OptArg],
  ['itemize', EnvOp.OptArg], ['enumerate', EnvOp.OptArg], ['description', EnvOp.OptArg],
  ['tabular', EnvOp.Tabular], ['longtable', EnvOp.Tabular], ['array', EnvOp.Tabular],
  ['tabular*', EnvOp.TabularStar], ['tabularx', EnvOp.TabularStar], ['tabulary', EnvOp.TabularStar],
  ['minipage', EnvOp.BoxWidth], ['subfigure', EnvOp.BoxWidth], ['subtable', EnvOp.BoxWidth], ['column', EnvOp.BoxWidth],
  ['wrapfigure', EnvOp.WrapFloat], ['wraptable', EnvOp.WrapFloat],
  ['multicols', EnvOp.OneBrace],
]);

const END_TAG_MAP = new Map<string, string>();
for (const [env, op] of ENV_MAP) {
  if (op === EnvOp.Skip || op === EnvOp.DisplayMath || op === EnvOp.InlineMath) {
    END_TAG_MAP.set(env, `\\end{${env}}`);
  }
}

const enum CmdOp {
  End = 1,
  Begin = 2,
  Verb = 3,
  LstInline = 4,
  MintInline = 5,
  Caption = 6,
  CaptionOf = 7,
  Section = 8,
  Skip1 = 9,
  Skip2 = 10,
  Skip3 = 11,
  Skip1Keep2 = 12,
  Skip2Keep3 = 13,
  SkipOpt = 14,
  MacroDef = 15,
}

const CMD_MAP = new Map<string, CmdOp>([
  ['end', CmdOp.End],
  ['begin', CmdOp.Begin],
  ['verb', CmdOp.Verb],
  ['lstinline', CmdOp.LstInline],
  ['mintinline', CmdOp.MintInline],
  ['caption', CmdOp.Caption],
  ['subcaption', CmdOp.Caption],
  ['captionof', CmdOp.CaptionOf],
  ['part', CmdOp.Section],
  ['chapter', CmdOp.Section],
  ['section', CmdOp.Section],
  ['subsection', CmdOp.Section],
  // Labels & refs
  ['label', CmdOp.Skip1], ['ref', CmdOp.Skip1], ['eqref', CmdOp.Skip1],
  ['pageref', CmdOp.Skip1], ['autoref', CmdOp.Skip1], ['nameref', CmdOp.Skip1],
  ['cref', CmdOp.Skip1], ['Cref', CmdOp.Skip1], ['cpageref', CmdOp.Skip1], ['Cpageref', CmdOp.Skip1],
  ['vref', CmdOp.Skip1], ['Vref', CmdOp.Skip1], ['vpageref', CmdOp.Skip1],
  ['labelcref', CmdOp.Skip1], ['labelcpageref', CmdOp.Skip1],
  ['namecref', CmdOp.Skip1], ['nameCref', CmdOp.Skip1], ['lcnamecref', CmdOp.Skip1],
  ['subref', CmdOp.Skip1], ['fullref', CmdOp.Skip1],
  // Citations
  ['cite', CmdOp.Skip1], ['citet', CmdOp.Skip1], ['citep', CmdOp.Skip1],
  ['citealt', CmdOp.Skip1], ['citealp', CmdOp.Skip1], ['citeauthor', CmdOp.Skip1],
  ['citeyear', CmdOp.Skip1], ['citeyearpar', CmdOp.Skip1], ['citenum', CmdOp.Skip1],
  ['citeonline', CmdOp.Skip1], ['citeA', CmdOp.Skip1], ['citeNP', CmdOp.Skip1],
  ['shortcite', CmdOp.Skip1], ['shortciteN', CmdOp.Skip1],
  ['autocite', CmdOp.Skip1], ['textcite', CmdOp.Skip1], ['parencite', CmdOp.Skip1],
  ['footcite', CmdOp.Skip1], ['smartcite', CmdOp.Skip1], ['supercite', CmdOp.Skip1],
  ['fullcite', CmdOp.Skip1], ['nocite', CmdOp.Skip1], ['cites', CmdOp.Skip1],
  ['parencites', CmdOp.Skip1], ['textcites', CmdOp.Skip1], ['autocites', CmdOp.Skip1],
  ['Cite', CmdOp.Skip1], ['Citet', CmdOp.Skip1], ['Citep', CmdOp.Skip1],
  ['Autocite', CmdOp.Skip1], ['Textcite', CmdOp.Skip1], ['Parencite', CmdOp.Skip1],
  // Files, graphics & metadata
  ['bibliography', CmdOp.Skip1], ['bibliographystyle', CmdOp.Skip1], ['addbibresource', CmdOp.Skip1],
  ['input', CmdOp.Skip1], ['include', CmdOp.Skip1], ['subfile', CmdOp.Skip1],
  ['includegraphics', CmdOp.Skip1], ['graphicspath', CmdOp.Skip1], ['DeclareGraphicsExtensions', CmdOp.Skip1],
  ['usepackage', CmdOp.Skip1], ['RequirePackage', CmdOp.Skip1], ['documentclass', CmdOp.Skip1],
  ['LoadClass', CmdOp.Skip1], ['pagestyle', CmdOp.Skip1], ['thispagestyle', CmdOp.Skip1],
  ['pagenumbering', CmdOp.Skip1], ['hypersetup', CmdOp.Skip1], ['geometry', CmdOp.Skip1],
  ['lstset', CmdOp.Skip1], ['tikzset', CmdOp.Skip1], ['pgfplotsset', CmdOp.Skip1],
  ['url', CmdOp.Skip1], ['path', CmdOp.Skip1], ['nolinkurl', CmdOp.Skip1],
  ['email', CmdOp.Skip1], ['doi', CmdOp.Skip1], ['orcid', CmdOp.Skip1],
  ['color', CmdOp.Skip1], ['vspace', CmdOp.Skip1], ['hspace', CmdOp.Skip1],
  ['phantom', CmdOp.Skip1], ['hphantom', CmdOp.Skip1], ['vphantom', CmdOp.Skip1],
  ['stepcounter', CmdOp.Skip1], ['refstepcounter', CmdOp.Skip1],
  ['selectlanguage', CmdOp.Skip1], ['labelformat', CmdOp.Skip1],
  // 2-arg skip
  ['crefrange', CmdOp.Skip2], ['Crefrange', CmdOp.Skip2],
  ['cpagerefrange', CmdOp.Skip2], ['Cpagerefrange', CmdOp.Skip2],
  ['vrefrange', CmdOp.Skip2], ['vpagerefrange', CmdOp.Skip2],
  ['setcounter', CmdOp.Skip2], ['addtocounter', CmdOp.Skip2],
  ['setlength', CmdOp.Skip2], ['addtolength', CmdOp.Skip2],
  ['numberwithin', CmdOp.Skip2], ['counterwithin', CmdOp.Skip2],
  ['import', CmdOp.Skip2], ['subimport', CmdOp.Skip2],
  ['colorlet', CmdOp.Skip2], ['rule', CmdOp.Skip2], ['fontsize', CmdOp.Skip2],
  // 3-arg skip
  ['definecolor', CmdOp.Skip3], ['crefname', CmdOp.Skip3], ['Crefname', CmdOp.Skip3],
  // Skip first arg, keep prose in next arg
  ['href', CmdOp.Skip1Keep2], ['textcolor', CmdOp.Skip1Keep2],
  ['colorbox', CmdOp.Skip1Keep2], ['foreignlanguage', CmdOp.Skip1Keep2],
  ['fcolorbox', CmdOp.Skip2Keep3],
  ['hyperref', CmdOp.SkipOpt],
  // Macro definitions
  ['newcommand', CmdOp.MacroDef], ['renewcommand', CmdOp.MacroDef],
  ['providecommand', CmdOp.MacroDef], ['DeclareMathOperator', CmdOp.MacroDef],
]);

function isAsciiLetter(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

function isWordStartOrBody(c: number): boolean {
  if (c < 128) return ASCII_WORD[c] === 1;
  return c >= 0x00C0 && c <= 0x024F && c !== 0x00D7 && c !== 0x00F7;
}

function isAccentSymbol(c: number): boolean {
  return c === 34 || c === 39 || c === 96 || c === 94 || c === 126 || c === 61 || c === 46;
}

function isUncommentedAt(source: string, idx: number): boolean {
  let bs = 0;
  for (let k = idx - 1; k >= 0 && source.charCodeAt(k) === 92; k--) bs++;
  if ((bs & 1) === 1) return false;
  let lineStart = source.lastIndexOf('\n', idx - 1);
  lineStart = lineStart < 0 ? 0 : lineStart + 1;
  for (let p = lineStart; p < idx; p++) {
    const ch = source.charCodeAt(p);
    if (ch === 92 /* \ */) { p++; continue; }
    if (ch === 37 /* % */) return false;
  }
  return true;
}

function findUncommentedEndTag(source: string, endTag: string, from: number): number {
  let pos = from;
  const n = source.length;
  while (pos < n) {
    const idx = source.indexOf(endTag, pos);
    if (idx < 0) return n;
    if (isUncommentedAt(source, idx)) return idx + endTag.length;
    pos = idx + endTag.length;
  }
  return n;
}

function findUncommentedBeginDocument(source: string): number {
  let pos = 0;
  const n = source.length;
  while (pos < n) {
    const idx = source.indexOf('\\begin{document}', pos);
    if (idx < 0) return 0;
    if (isUncommentedAt(source, idx)) return idx + 16;
    pos = idx + 16;
  }
  return 0;
}

function skipHorizontalSpaces(source: string, i: number, n: number): number {
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 32 || c === 9) i++;
    else break;
  }
  return i;
}

function skipSoftWs(source: string, i: number, n: number): number {
  let nlSeen = 0;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13) { i++; continue; }
    if (c === 10) {
      nlSeen++;
      if (nlSeen > 1) break;
      i++;
      continue;
    }
    break;
  }
  return i;
}

function skipOptBracket(source: string, start: number, n: number): number {
  const k = skipHorizontalSpaces(source, start, n);
  if (k >= n || source.charCodeAt(k) !== 91 /* [ */) return start;
  let i = k + 1;
  let bracketDepth = 1;
  let braceDepth = 0;
  while (i < n && bracketDepth > 0) {
    const c = source.charCodeAt(i);
    if (c === 92) { i += 2; continue; }
    if (c === 37) {
      const nl = source.indexOf('\n', i + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (c === 10 && i + 1 < n && (source.charCodeAt(i + 1) === 10 || (source.charCodeAt(i + 1) === 13 && source.charCodeAt(i + 2) === 10))) {
      return start;
    }
    if (c === 123) braceDepth++;
    else if (c === 125 && braceDepth > 0) braceDepth--;
    else if (braceDepth === 0) {
      if (c === 91) bracketDepth++;
      else if (c === 93) bracketDepth--;
    }
    i++;
  }
  return bracketDepth === 0 ? i : start;
}

function skipBraceGroup(source: string, start: number, n: number): number {
  const k = skipSoftWs(source, start, n);
  if (k >= n || source.charCodeAt(k) !== 123 /* { */) return start;
  let i = k + 1;
  let depth = 1;
  while (i < n && depth > 0) {
    const c = source.charCodeAt(i);
    if (c === 92) { i += 2; continue; }
    if (c === 37) {
      const nl = source.indexOf('\n', i + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (c === 123) depth++;
    else if (c === 125) depth--;
    i++;
  }
  return depth === 0 ? i : n;
}

function skipInlineDollarMath(source: string, start: number, n: number): number {
  let i = start;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 36) return i + 1;
    if (c === 92) { i += 2; continue; }
    if (c === 37) {
      const nl = source.indexOf('\n', i + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (c === 10 && i + 1 < n) {
      const nxt = source.charCodeAt(i + 1);
      if (nxt === 10 || (nxt === 13 && i + 2 < n && source.charCodeAt(i + 2) === 10)) {
        return i + 1;
      }
    }
    i++;
  }
  return n;
}

function skipDoubleDollarMath(source: string, start: number, n: number): number {
  let i = start;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 36 && i + 1 < n && source.charCodeAt(i + 1) === 36) return i + 2;
    if (c === 92) { i += 2; continue; }
    if (c === 37) {
      const nl = source.indexOf('\n', i + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    i++;
  }
  return n;
}

function skipBackslashDelimMath(source: string, start: number, n: number, closeCode: number): number {
  let i = start;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === 92 && i + 1 < n) {
      if (source.charCodeAt(i + 1) === closeCode) return i + 2;
      i += 2;
      continue;
    }
    if (c === 37) {
      const nl = source.indexOf('\n', i + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    i++;
  }
  return n;
}

function skipInlineDelimitedVerb(source: string, start: number, n: number): number {
  if (start >= n) return n;
  const delim = source.charCodeAt(start);
  if (delim === 10 || delim === 13 || isAsciiLetter(delim)) return start;
  let i = start + 1;
  while (i < n) {
    const c = source.charCodeAt(i);
    if (c === delim) return i + 1;
    if (c === 10 || c === 13) return i;
    i++;
  }
  return n;
}

function cleanSectionTitle(raw: string): string {
  const cleaned = raw
    .replace(/\\(?:label|ref|eqref|cref|Cref|cite[a-z]*)(?:\[[^\]]*\])?\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?\s*/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || t('editor.untitled');
}

function makeSectionEntry(
  title: string,
  pW: number, pC: number,
  cW: number, cC: number,
  mIn: number, mDisp: number,
): WordCountSection {
  const words = pW + cW;
  const cjkChars = pC + cC;
  return {
    title,
    words,
    cjkChars,
    totalUnits: words + cjkChars,
    prose: { words: pW, cjkChars: pC, totalUnits: pW + pC },
    captions: { words: cW, cjkChars: cC, totalUnits: cW + cC },
    math: { inline: mIn, display: mDisp, total: mIn + mDisp },
  };
}

// =====================================================================
// Single-pass Lexer + Clean-Boundary Chunking for Incremental Updates
// =====================================================================

interface CountChunk {
  start: number;
  end: number;
  proseW: number;
  proseC: number;
  capW: number;
  capC: number;
  mathIn: number;
  mathDisp: number;
  startsSection: boolean;
  sectionTitle: string;
}

interface ScanRangeResult {
  chunks: CountChunk[];
  endPos: number;
  cleanExit: boolean;
  hitEndDoc: boolean;
  endDocPos: number;
}

const CHUNK_TARGET_CHARS = 8192;
const INCREMENTAL_MIN_CHARS = 32768;

function consumeWordTail(source: string, i: number, n: number): number {
  for (;;) {
    while (i < n) {
      const wc = source.charCodeAt(i);
      if (wc < 128 && ASCII_WORD[wc] === 1) i++;
      else break;
    }
    if (i >= n) return i;
    const wc = source.charCodeAt(i);
    if (wc < 128) {
      if (ASCII_WORD[wc] === 0) return i;
      if ((wc === 45 || wc === 39) && i + 1 < n && isWordStartOrBody(source.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      if (wc === 46 && i > 0 && i + 1 < n) {
        const prev = source.charCodeAt(i - 1);
        const next = source.charCodeAt(i + 1);
        if (prev >= 48 && prev <= 57 && next >= 48 && next <= 57) {
          i += 2;
          continue;
        }
      }
      if (wc === 92 && i + 2 < n && isAccentSymbol(source.charCodeAt(i + 1))) {
        const after = source.charCodeAt(i + 2);
        if (isWordStartOrBody(after)) { i += 3; continue; }
        if (after === 123) {
          const closeIdx = source.indexOf('}', i + 3);
          if (closeIdx > i + 3 && closeIdx - i <= 8) { i = closeIdx + 1; continue; }
        }
      }
      return i;
    }
    if (wc === 0x2019 && i + 1 < n && isWordStartOrBody(source.charCodeAt(i + 1))) {
      i += 2;
      continue;
    }
    if (wc >= 0x00C0 && wc <= 0x024F && wc !== 0x00D7 && wc !== 0x00F7) {
      i++;
      continue;
    }
    return i;
  }
}

function skipSpecialCommand(source: string, op: CmdOp, j: number, n: number): number {
  switch (op) {
    case CmdOp.Skip1: {
      let k = skipOptBracket(source, j, n);
      k = skipOptBracket(source, k, n);
      return skipBraceGroup(source, k, n);
    }
    case CmdOp.Verb:
      return skipInlineDelimitedVerb(source, j, n);
    case CmdOp.LstInline: {
      let k = skipOptBracket(source, j, n);
      k = skipHorizontalSpaces(source, k, n);
      return (k < n && source.charCodeAt(k) === 123) ? skipBraceGroup(source, k, n) : skipInlineDelimitedVerb(source, k, n);
    }
    case CmdOp.MintInline: {
      let k = skipOptBracket(source, j, n);
      k = skipBraceGroup(source, k, n);
      k = skipHorizontalSpaces(source, k, n);
      return (k < n && source.charCodeAt(k) === 123) ? skipBraceGroup(source, k, n) : skipInlineDelimitedVerb(source, k, n);
    }
    case CmdOp.Skip2: {
      let k = skipOptBracket(source, j, n);
      k = skipBraceGroup(source, k, n);
      return skipBraceGroup(source, k, n);
    }
    case CmdOp.Skip3: {
      let k = skipOptBracket(source, j, n);
      k = skipBraceGroup(source, k, n);
      k = skipBraceGroup(source, k, n);
      return skipBraceGroup(source, k, n);
    }
    case CmdOp.Skip1Keep2:
      return skipBraceGroup(source, skipOptBracket(source, j, n), n);
    case CmdOp.Skip2Keep3: {
      let k = skipOptBracket(source, j, n);
      k = skipBraceGroup(source, k, n);
      return skipBraceGroup(source, k, n);
    }
    case CmdOp.SkipOpt:
      return skipOptBracket(source, j, n);
    case CmdOp.MacroDef: {
      let k = skipHorizontalSpaces(source, j, n);
      if (k < n && source.charCodeAt(k) === 123) k = skipBraceGroup(source, k, n);
      else if (k < n && source.charCodeAt(k) === 92) {
        k++;
        while (k < n && isAsciiLetter(source.charCodeAt(k))) k++;
      }
      k = skipOptBracket(source, k, n);
      k = skipOptBracket(source, k, n);
      return skipBraceGroup(source, k, n);
    }
    default:
      return j;
  }
}

interface ScanState {
  i: number;
  chunkStart: number;
  chunkStartsSec: boolean;
  chunkSecTitle: string;
  proseW: number;
  proseC: number;
  capW: number;
  capC: number;
  mathIn: number;
  mathDisp: number;
  braceDepth: number;
  inCaption: boolean;
  captionDepth: number;
  hitEndDoc: boolean;
  endDocPos: number;
}

function handleBackslashCommand(
  source: string,
  n: number,
  op: CmdOp,
  j: number,
  st: ScanState,
  chunks: CountChunk[],
): void {
  const i = st.i;

  if (op === CmdOp.Begin) {
    const bOpen = skipHorizontalSpaces(source, j, n);
    if (bOpen < n && source.charCodeAt(bOpen) === 123) {
      const bClose = source.indexOf('}', bOpen + 1);
      if (bClose > bOpen) {
        const env = source.slice(bOpen + 1, bClose).trim();
        let k = bClose + 1;
        const envOp = ENV_MAP.get(env);
        if (envOp === EnvOp.Skip) {
          const endTag = END_TAG_MAP.get(env)!;
          const endIdx = source.indexOf(endTag, k);
          st.i = endIdx >= 0 ? endIdx + endTag.length : n;
        } else if (envOp === EnvOp.DisplayMath) {
          st.mathDisp++;
          st.i = findUncommentedEndTag(source, END_TAG_MAP.get(env)!, k);
        } else if (envOp === EnvOp.InlineMath) {
          st.mathIn++;
          st.i = findUncommentedEndTag(source, '\\end{math}', k);
        } else if (envOp === EnvOp.OptArg) {
          st.i = skipOptBracket(source, k, n);
        } else if (envOp === EnvOp.Tabular) {
          k = skipOptBracket(source, k, n);
          st.i = skipBraceGroup(source, k, n);
        } else if (envOp === EnvOp.TabularStar) {
          k = skipBraceGroup(source, k, n);
          k = skipOptBracket(source, k, n);
          st.i = skipBraceGroup(source, k, n);
        } else if (envOp === EnvOp.BoxWidth) {
          k = skipOptBracket(source, k, n);
          k = skipOptBracket(source, k, n);
          k = skipOptBracket(source, k, n);
          st.i = skipBraceGroup(source, k, n);
        } else if (envOp === EnvOp.WrapFloat) {
          k = skipOptBracket(source, k, n);
          k = skipBraceGroup(source, k, n);
          st.i = skipBraceGroup(source, k, n);
        } else if (envOp === EnvOp.OneBrace) {
          st.i = skipBraceGroup(source, k, n);
        } else {
          st.i = k;
        }
        return;
      }
    }
    st.i = j;
    return;
  }

  if (op === CmdOp.End) {
    const bOpen = skipHorizontalSpaces(source, j, n);
    if (bOpen < n && source.charCodeAt(bOpen) === 123) {
      const bClose = source.indexOf('}', bOpen + 1);
      if (bClose > bOpen) {
        if (source.slice(bOpen + 1, bClose).trim() === 'document') {
          st.hitEndDoc = true;
          st.endDocPos = i;
          return;
        }
        st.i = bClose + 1;
        return;
      }
    }
    st.i = j;
    return;
  }

  if (op === CmdOp.Caption || op === CmdOp.CaptionOf) {
    let k = op === CmdOp.CaptionOf ? skipBraceGroup(source, j, n) : j;
    k = skipOptBracket(source, k, n);
    const openBrace = skipSoftWs(source, k, n);
    if (openBrace < n && source.charCodeAt(openBrace) === 123) {
      st.braceDepth++;
      if (!st.inCaption) { st.inCaption = true; st.captionDepth = st.braceDepth; }
      st.i = openBrace + 1;
    } else {
      st.i = k;
    }
    return;
  }

  if (op === CmdOp.Section) {
    if (st.inCaption) { st.i = j; return; }
    const afterOpt = skipOptBracket(source, j, n);
    const openBrace = skipSoftWs(source, afterOpt, n);
    if (openBrace < n && source.charCodeAt(openBrace) === 123) {
      const closeBrace = skipBraceGroup(source, openBrace, n);
      if (i > st.chunkStart || st.chunkStartsSec) {
        chunks.push({
          start: st.chunkStart, end: i,
          proseW: st.proseW, proseC: st.proseC,
          capW: st.capW, capC: st.capC,
          mathIn: st.mathIn, mathDisp: st.mathDisp,
          startsSection: st.chunkStartsSec, sectionTitle: st.chunkSecTitle,
        });
      }
      st.chunkStart = i;
      st.proseW = 0; st.proseC = 0; st.capW = 0; st.capC = 0; st.mathIn = 0; st.mathDisp = 0;
      st.chunkStartsSec = true;
      st.chunkSecTitle = cleanSectionTitle(source.slice(openBrace + 1, Math.max(openBrace + 1, closeBrace - 1)));
      st.i = openBrace;
    } else {
      st.i = afterOpt;
    }
    return;
  }

  st.i = skipSpecialCommand(source, op, j, n);
}

function scanRangeToChunks(source: string, start: number, limit: number): ScanRangeResult {
  const n = source.length;
  const stop = Math.min(limit, n);
  const chunks: CountChunk[] = [];
  const mainTbl = ASCII_MAIN;
  const wordTbl = ASCII_WORD;

  let i = start;
  let chunkStart = start;
  let chunkStartsSec = false;
  let chunkSecTitle = '';
  let proseW = 0;
  let proseC = 0;
  let capW = 0;
  let capC = 0;
  let mathIn = 0;
  let mathDisp = 0;
  let braceDepth = 0;
  let inCaption = false;
  let captionDepth = -1;

  const st: ScanState = {
    i: start, chunkStart: start, chunkStartsSec: false, chunkSecTitle: '',
    proseW: 0, proseC: 0, capW: 0, capC: 0, mathIn: 0, mathDisp: 0,
    braceDepth: 0, inCaption: false, captionDepth: -1, hitEndDoc: false, endDocPos: n,
  };

  while (i < stop) {
    const c = source.charCodeAt(i);
    if (c < 128) {
      const m = mainTbl[c];
      if (m === 0) { i++; continue; }
      if (m === 1) {
        if (inCaption) capW++; else proseW++;
        i++;
        while (i < n) {
          const wc = source.charCodeAt(i);
          if (wc < 128 && wordTbl[wc] === 1) i++;
          else {
            if (wc >= 128 || (wordTbl[wc] === 2 && (wc !== 46 || (source.charCodeAt(i - 1) >= 48 && source.charCodeAt(i - 1) <= 57)))) {
              i = consumeWordTail(source, i, n);
            }
            break;
          }
        }
        continue;
      }
      if (m === 7) {
        i++;
        if (braceDepth === 0 && !inCaption && i - chunkStart >= CHUNK_TARGET_CHARS && i < stop) {
          chunks.push({
            start: chunkStart, end: i, proseW, proseC, capW, capC, mathIn, mathDisp,
            startsSection: chunkStartsSec, sectionTitle: chunkSecTitle,
          });
          chunkStart = i; chunkStartsSec = false; chunkSecTitle = '';
          proseW = 0; proseC = 0; capW = 0; capC = 0; mathIn = 0; mathDisp = 0;
        }
        continue;
      }
      if (m === 4) {
        const nl = source.indexOf('\n', i + 1);
        i = nl < 0 ? n : nl + 1;
        if (braceDepth === 0 && !inCaption && i - chunkStart >= CHUNK_TARGET_CHARS && i < stop) {
          chunks.push({
            start: chunkStart, end: i, proseW, proseC, capW, capC, mathIn, mathDisp,
            startsSection: chunkStartsSec, sectionTitle: chunkSecTitle,
          });
          chunkStart = i; chunkStartsSec = false; chunkSecTitle = '';
          proseW = 0; proseC = 0; capW = 0; capC = 0; mathIn = 0; mathDisp = 0;
        }
        continue;
      }
      if (m === 3) {
        if (i + 1 < n && source.charCodeAt(i + 1) === 36) {
          mathDisp++;
          i = skipDoubleDollarMath(source, i + 2, n);
        } else {
          mathIn++;
          i = skipInlineDollarMath(source, i + 1, n);
        }
        continue;
      }
      if (m === 5) { braceDepth++; i++; continue; }
      if (m === 6) {
        if (braceDepth > 0) braceDepth--;
        if (inCaption && braceDepth < captionDepth) { inCaption = false; captionDepth = -1; }
        i++;
        continue;
      }

      // m === 2: backslash command (fast-path symbols & formatting macros without state copy)
      if (i + 1 >= n) { i = n; break; }
      const next = source.charCodeAt(i + 1);
      if (next >= 128 || ASCII_LETTER_AT[next] === 0 || next === 64) {
        if (next === 91 /* \[ */) {
          mathDisp++;
          i = skipBackslashDelimMath(source, i + 2, n, 93 /* ] */);
        } else if (next === 40 /* \( */) {
          mathIn++;
          i = skipBackslashDelimMath(source, i + 2, n, 41 /* ) */);
        } else {
          i += 2;
        }
        continue;
      }

      let j = i + 2;
      while (j < n) {
        const cc = source.charCodeAt(j);
        if (cc < 128 && ASCII_LETTER_AT[cc] === 1) j++;
        else break;
      }
      const cmdLen = j - (i + 1);
      const op = (cmdLen >= 2 && cmdLen <= 25) ? CMD_MAP.get(source.slice(i + 1, j)) : undefined;
      if (j < n && source.charCodeAt(j) === 42 /* * */) j++;

      if (op === undefined) { i = j; continue; }
      if (op >= CmdOp.Skip1) { i = skipSpecialCommand(source, op, j, n); continue; }

      st.i = i; st.chunkStart = chunkStart; st.chunkStartsSec = chunkStartsSec; st.chunkSecTitle = chunkSecTitle;
      st.proseW = proseW; st.proseC = proseC; st.capW = capW; st.capC = capC;
      st.mathIn = mathIn; st.mathDisp = mathDisp;
      st.braceDepth = braceDepth; st.inCaption = inCaption; st.captionDepth = captionDepth;
      handleBackslashCommand(source, n, op, j, st, chunks);
      i = st.i; chunkStart = st.chunkStart; chunkStartsSec = st.chunkStartsSec; chunkSecTitle = st.chunkSecTitle;
      proseW = st.proseW; proseC = st.proseC; capW = st.capW; capC = st.capC;
      mathIn = st.mathIn; mathDisp = st.mathDisp;
      braceDepth = st.braceDepth; inCaption = st.inCaption; captionDepth = st.captionDepth;
      if (st.hitEndDoc) {
        if (i > chunkStart || chunkStartsSec) {
          chunks.push({
            start: chunkStart, end: i, proseW, proseC, capW, capC, mathIn, mathDisp,
            startsSection: chunkStartsSec, sectionTitle: chunkSecTitle,
          });
        }
        return { chunks, endPos: i, cleanExit: true, hitEndDoc: true, endDocPos: st.endDocPos };
      }
      continue;
    }

    if (c >= 0x3000) {
      if ((c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF) || (c >= 0xF900 && c <= 0xFAFF) || c === 0x3007) {
        if (inCaption) capC++; else proseC++;
        i++;
        continue;
      }
      if (c >= 0xD840 && c <= 0xD87F && i + 1 < n) {
        const lo = source.charCodeAt(i + 1);
        if (lo >= 0xDC00 && lo <= 0xDFFF) {
          if (inCaption) capC++; else proseC++;
          i += 2;
          continue;
        }
      }
      i++;
      continue;
    }

    if (c >= 0x00C0 && c <= 0x024F && c !== 0x00D7 && c !== 0x00F7) {
      if (inCaption) capW++; else proseW++;
      i = consumeWordTail(source, i + 1, n);
      continue;
    }
    i++;
  }

  if (i > chunkStart || chunkStartsSec) {
    chunks.push({
      start: chunkStart, end: i, proseW, proseC, capW, capC, mathIn, mathDisp,
      startsSection: chunkStartsSec, sectionTitle: chunkSecTitle,
    });
  }
  return {
    chunks,
    endPos: i,
    cleanExit: i === stop && braceDepth === 0 && !inCaption,
    hitEndDoc: false,
    endDocPos: n,
  };
}

function summarizeChunks(chunks: CountChunk[]): WordCountSummary {
  let totalPW = 0, totalPC = 0, totalCW = 0, totalCC = 0, totalMI = 0, totalMD = 0;
  let hasSections = false;
  for (let k = 0; k < chunks.length; k++) {
    const ch = chunks[k];
    totalPW += ch.proseW;
    totalPC += ch.proseC;
    totalCW += ch.capW;
    totalCC += ch.capC;
    totalMI += ch.mathIn;
    totalMD += ch.mathDisp;
    if (ch.startsSection) hasSections = true;
  }

  const sections: WordCountSection[] = [];
  if (hasSections) {
    let curTitle = '';
    let inFirstSec = false;
    let sPW = 0, sPC = 0, sCW = 0, sCC = 0, sMI = 0, sMD = 0;
    for (let k = 0; k < chunks.length; k++) {
      const ch = chunks[k];
      if (ch.startsSection) {
        if (!inFirstSec) {
          if (sPW + sPC + sCW + sCC + sMI + sMD > 0) {
            sections.push(makeSectionEntry(t('wordCount.abstractIntro'), sPW, sPC, sCW, sCC, sMI, sMD));
          }
          inFirstSec = true;
        } else {
          sections.push(makeSectionEntry(curTitle, sPW, sPC, sCW, sCC, sMI, sMD));
        }
        curTitle = ch.sectionTitle;
        sPW = ch.proseW; sPC = ch.proseC; sCW = ch.capW; sCC = ch.capC; sMI = ch.mathIn; sMD = ch.mathDisp;
      } else {
        sPW += ch.proseW; sPC += ch.proseC; sCW += ch.capW; sCC += ch.capC; sMI += ch.mathIn; sMD += ch.mathDisp;
      }
    }
    if (inFirstSec) {
      sections.push(makeSectionEntry(curTitle, sPW, sPC, sCW, sCC, sMI, sMD));
    }
  }

  const prose: WordCountBucket = { words: totalPW, cjkChars: totalPC, totalUnits: totalPW + totalPC };
  const captions: WordCountBucket = { words: totalCW, cjkChars: totalCC, totalUnits: totalCW + totalCC };
  const math: WordCountMath = { inline: totalMI, display: totalMD, total: totalMI + totalMD };
  const words = totalPW + totalCW;
  const cjkChars = totalPC + totalCC;

  return {
    words,
    cjkChars,
    totalUnits: words + cjkChars,
    prose,
    captions,
    math,
    sections,
  };
}

interface IncrementalCache {
  source: string;
  bodyStart: number;
  hitEndDoc: boolean;
  endDocPos: number;
  chunks: CountChunk[];
  summary: WordCountSummary;
}

let lastCache: IncrementalCache | null = null;

function findDiffWindow(prev: string, next: string): { diffStart: number; oldEnd: number; newEnd: number } {
  const minLen = Math.min(prev.length, next.length);
  const STEP = 131072;
  let lo = 0;
  while (lo + STEP <= minLen && prev.slice(lo, lo + STEP) === next.slice(lo, lo + STEP)) lo += STEP;
  while (lo + 4096 <= minLen && prev.slice(lo, lo + 4096) === next.slice(lo, lo + 4096)) lo += 4096;
  while (lo < minLen && prev.charCodeAt(lo) === next.charCodeAt(lo)) lo++;

  let hiOld = prev.length;
  let hiNew = next.length;
  while (hiOld - STEP >= lo && hiNew - STEP >= lo && prev.slice(hiOld - STEP, hiOld) === next.slice(hiNew - STEP, hiNew)) {
    hiOld -= STEP;
    hiNew -= STEP;
  }
  while (hiOld - 4096 >= lo && hiNew - 4096 >= lo && prev.slice(hiOld - 4096, hiOld) === next.slice(hiNew - 4096, hiNew)) {
    hiOld -= 4096;
    hiNew -= 4096;
  }
  while (hiOld > lo && hiNew > lo && prev.charCodeAt(hiOld - 1) === next.charCodeAt(hiNew - 1)) {
    hiOld--;
    hiNew--;
  }
  return { diffStart: lo, oldEnd: hiOld, newEnd: hiNew };
}

function cloneSummary(s: WordCountSummary): WordCountSummary {
  return {
    words: s.words,
    cjkChars: s.cjkChars,
    totalUnits: s.totalUnits,
    prose: { ...s.prose },
    captions: { ...s.captions },
    math: { ...s.math },
    sections: s.sections.slice(),
  };
}

function tryIncrementalUpdate(source: string, cache: IncrementalCache): IncrementalCache | null {
  if (source === cache.source) return cache;
  const { diffStart, oldEnd } = findDiffWindow(cache.source, source);
  const delta = source.length - cache.source.length;

  // Preamble or \begin{document} touched -> do full rescan
  if (diffStart <= cache.bodyStart) return null;

  // Edit strictly after \end{document} -> body counts unchanged
  if (cache.hitEndDoc && diffStart >= cache.endDocPos + 14) {
    return { ...cache, source };
  }
  // Edit touched \end{document} -> full rescan
  if (cache.hitEndDoc && oldEnd >= cache.endDocPos - 16) return null;

  const oldChunks = cache.chunks;
  if (!oldChunks.length) return null;

  // Find first chunk covering diffStart (step back 1 chunk if diff lands on its exact start)
  let firstDirty = 0;
  let lo = 0;
  let hi = oldChunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (oldChunks[mid].start <= diffStart) {
      firstDirty = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Never start inside a section-starting chunk whose preceding line may have been commented/uncommented
  while (firstDirty > 0 && (diffStart <= oldChunks[firstDirty].start + 1 || oldChunks[firstDirty].startsSection)) {
    firstDirty--;
  }
  const dirtyStart = oldChunks[firstDirty].start;

  // Find first clean chunk strictly after oldEnd that is NOT a mid-section continuation edge
  let suffixIdx = oldChunks.length;
  for (let k = firstDirty + 1; k < oldChunks.length; k++) {
    if (oldChunks[k].start > oldEnd + 1 && !oldChunks[k].startsSection) {
      suffixIdx = k;
      break;
    }
  }

  const dirtyLimit = suffixIdx < oldChunks.length ? oldChunks[suffixIdx].start + delta : source.length;
  if (dirtyLimit < dirtyStart) return null;

  const partial = scanRangeToChunks(source, dirtyStart, dirtyLimit);

  let nextChunks: CountChunk[];
  let nextHitEndDoc = cache.hitEndDoc;
  let nextEndDocPos = cache.hitEndDoc ? cache.endDocPos + delta : source.length;

  if (suffixIdx < oldChunks.length && partial.cleanExit && !partial.hitEndDoc) {
    nextChunks = oldChunks.slice(0, firstDirty);
    for (let k = 0; k < partial.chunks.length; k++) nextChunks.push(partial.chunks[k]);
    for (let k = suffixIdx; k < oldChunks.length; k++) {
      const c = oldChunks[k];
      nextChunks.push({ ...c, start: c.start + delta, end: c.end + delta });
    }
  } else {
    // State spilled past dirtyLimit (e.g. new unclosed verbatim/caption/\end{document}): rescan clean tail
    const tail = (suffixIdx === oldChunks.length || partial.hitEndDoc)
      ? partial
      : scanRangeToChunks(source, dirtyStart, source.length);
    nextChunks = oldChunks.slice(0, firstDirty);
    for (let k = 0; k < tail.chunks.length; k++) nextChunks.push(tail.chunks[k]);
    nextHitEndDoc = tail.hitEndDoc;
    nextEndDocPos = tail.endDocPos;
  }

  const summary = summarizeChunks(nextChunks);
  return {
    source,
    bodyStart: cache.bodyStart,
    hitEndDoc: nextHitEndDoc,
    endDocPos: nextEndDocPos,
    chunks: nextChunks,
    summary,
  };
}

export function computeLatexWordCount(source: string, opts?: { bypassCache?: boolean }): WordCountSummary {
  if (!opts?.bypassCache && source.length >= INCREMENTAL_MIN_CHARS && lastCache) {
    const inc = tryIncrementalUpdate(source, lastCache);
    if (inc) {
      lastCache = inc;
      return cloneSummary(inc.summary);
    }
  }

  const bodyStart = findUncommentedBeginDocument(source);
  const scanned = scanRangeToChunks(source, bodyStart, source.length);
  const summary = summarizeChunks(scanned.chunks);

  if (!opts?.bypassCache && source.length >= INCREMENTAL_MIN_CHARS) {
    lastCache = {
      source,
      bodyStart,
      hitEndDoc: scanned.hitEndDoc,
      endDocPos: scanned.endDocPos,
      chunks: scanned.chunks,
      summary,
    };
    return cloneSummary(summary);
  }
  return summary;
}

export function formatWordCountBadge(summary: WordCountSummary, lang: Lang): string {
  if (lang === 'en') return `${summary.totalUnits.toLocaleString()} words`;
  if (summary.cjkChars > 0 && summary.words > 0) return `${summary.totalUnits.toLocaleString()} 字词`;
  return summary.cjkChars > 0 ? `${summary.cjkChars.toLocaleString()} 字` : `${summary.words.toLocaleString()} 词`;
}

function formatBucketSub(b: WordCountBucket, en: boolean): string {
  if (en) {
    if (b.cjkChars > 0 && b.words > 0) return `${b.words.toLocaleString()} EN · ${b.cjkChars.toLocaleString()} CJK`;
    return b.cjkChars > 0 ? `${b.cjkChars.toLocaleString()} CJK` : `${b.words.toLocaleString()} EN`;
  }
  if (b.cjkChars > 0 && b.words > 0) return `中文 ${b.cjkChars.toLocaleString()} · 英文 ${b.words.toLocaleString()}`;
  return b.cjkChars > 0 ? `中文 ${b.cjkChars.toLocaleString()}` : `英文 ${b.words.toLocaleString()}`;
}

export function openWordCountModal(source: string, lang: Lang): void {
  const summary = computeLatexWordCount(source);
  const en = lang === 'en';
  const rows = summary.sections.map((s) => {
    const mathNote = s.math.total > 0 ? (tr(en ? 'en' : 'zh', 'wordCount.math', { total: s.math.total })) : '';
    const capNote = s.captions.totalUnits > 0 ? (tr(en ? 'en' : 'zh', 'wordCount.cap', { v0: s.captions.totalUnits.toLocaleString() })) : '';
    return `<div class="ext-cmd-row"><span>${escHtml(s.title)}</span><span style="color:var(--ink-muted);font-variant-numeric:tabular-nums">${s.prose.totalUnits.toLocaleString()}${capNote}${mathNote}</span></div>`;
  }).join('');

  const { body } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'wordCount.wordCharacterCount'),
    width: 500,
    bodyHtml: `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px">
        <div class="ext-cmd-row" style="flex-direction:column;align-items:flex-start;gap:2px;background:var(--bg-subtle)">
          <span style="font-size:11.2px;color:var(--ink-muted)">${tr(en ? 'en' : 'zh', 'wordCount.prose')}</span>
          <strong style="font-size:15px;font-variant-numeric:tabular-nums">${summary.prose.totalUnits.toLocaleString()}</strong>
          <span style="font-size:11px;color:var(--ink-muted);font-variant-numeric:tabular-nums">${formatBucketSub(summary.prose, en)}</span>
        </div>
        <div class="ext-cmd-row" style="flex-direction:column;align-items:flex-start;gap:2px;background:var(--bg-subtle)">
          <span style="font-size:11.2px;color:var(--ink-muted)">${tr(en ? 'en' : 'zh', 'wordCount.captions')}</span>
          <strong style="font-size:15px;font-variant-numeric:tabular-nums">${summary.captions.totalUnits.toLocaleString()}</strong>
          <span style="font-size:11px;color:var(--ink-muted);font-variant-numeric:tabular-nums">${formatBucketSub(summary.captions, en)}</span>
        </div>
        <div class="ext-cmd-row" style="flex-direction:column;align-items:flex-start;gap:2px;background:var(--bg-subtle)">
          <span style="font-size:11.2px;color:var(--ink-muted)">${tr(en ? 'en' : 'zh', 'wordCount.math2')}</span>
          <strong style="font-size:15px;font-variant-numeric:tabular-nums">${summary.math.total.toLocaleString()}</strong>
          <span style="font-size:11px;color:var(--ink-muted);font-variant-numeric:tabular-nums">${tr(en ? 'en' : 'zh', 'wordCount.inlineDisplay', { inline: summary.math.inline, display: summary.math.display })}</span>
        </div>
      </div>
      ${rows ? `<div style="display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto">${rows}</div>` : `<div style="color:var(--ink-muted);font-size:12.4px">${tr(en ? 'en' : 'zh', 'wordCount.noSectionHeadingsIn')}</div>`}
    `,
    footerHtml: `<button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'diagClose')}</button>`,
  });
  body.querySelector<HTMLElement>('[data-close]')?.focus();
}
