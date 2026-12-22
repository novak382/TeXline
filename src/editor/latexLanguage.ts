import { StreamLanguage, HighlightStyle, syntaxHighlighting, StringStream } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

interface LatexState { inMath: number; envArg: 0 | 1 | 2; pendingEnvDir: 0 | 1 | -1; mathEnvStack: string[]; }

const PREAMBLE_CMDS = new Set('documentclass usepackage RequirePackage title author date maketitle newcommand renewcommand providecommand DeclareMathOperator newtheorem theoremstyle setlength linespread numberwithin setlist pgfplotsset hypersetup'.split(' '));
const SECTION_CMDS = new Set('part chapter section subsection subsubsection paragraph subparagraph'.split(' '));
const REF_CMDS = new Set('cite citet citep citeauthor citeyear citealp citealt ref eqref pageref autoref cref Cref label bibliography bibliographystyle input include subfile'.split(' '));
const MATH_ENVS = new Set('equation equation* align align* gather gather* multline multline* alignat alignat* flalign flalign* aligned alignedat split eqnarray eqnarray* matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix smallmatrix cases dcases rcases math displaymath'.split(' '));

export const latexStreamLanguage = StreamLanguage.define<LatexState>({
  name: 'latex',
  startState: () => ({ inMath: 0, envArg: 0, pendingEnvDir: 0, mathEnvStack: [] }),
  copyState: (s) => ({ ...s, mathEnvStack: s.mathEnvStack.slice() }),
  token(stream: StringStream, state: LatexState): string | null {
    if (stream.peek() === '%') { stream.skipToEnd(); return 'comment'; }
    if (state.envArg === 1) {
      if (stream.eatSpace()) return null;
      if (stream.eat('{')) { state.envArg = 2; return 'bracket'; }
      state.envArg = 0; state.pendingEnvDir = 0;
    } else if (state.envArg === 2) {
      state.envArg = 0; const dir = state.pendingEnvDir; state.pendingEnvDir = 0;
      const m = stream.match(/^[^{}\s%\\]+(?=\})/);
      if (m) {
        const env = typeof m === 'object' ? m[0] : stream.current();
        if (MATH_ENVS.has(env)) {
          if (dir === 1 && state.mathEnvStack.length < 32) state.mathEnvStack.push(env);
          else if (dir === -1) { const idx = state.mathEnvStack.lastIndexOf(env); if (idx >= 0) state.mathEnvStack.splice(idx); }
        }
        return 'typeName';
      }
    }
    if (stream.peek() === '\\') {
      stream.next(); const ch = stream.peek();
      if (!ch) return 'keyword';
      if (ch === '[' || ch === ']') { stream.next(); state.inMath = ch === '[' ? 2 : 0; return 'strong'; }
      if (ch === '(' || ch === ')') { stream.next(); state.inMath = ch === '(' ? 1 : 0; return 'strong'; }
      if (!/[a-zA-Z@]/.test(ch)) { stream.next(); return 'operator'; }
      stream.eatWhile(/[a-zA-Z@*]/);
      const cmd = stream.current().slice(1).replace(/\*$/, '');
      if (cmd === 'begin' || cmd === 'end') { state.envArg = 1; state.pendingEnvDir = cmd === 'begin' ? 1 : -1; return 'typeName'; }
      if (PREAMBLE_CMDS.has(cmd)) return 'meta';
      if (SECTION_CMDS.has(cmd)) return 'heading';
      if (REF_CMDS.has(cmd)) return 'link';
      return 'keyword';
    }
    if (stream.peek() === '$') {
      stream.next();
      if (stream.peek() === '$') { stream.next(); state.inMath = state.inMath === 2 ? 0 : 2; }
      else state.inMath = state.inMath === 1 ? 0 : 1;
      return 'strong';
    }
    const ch = stream.peek();
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']') { stream.next(); return 'bracket'; }
    if (ch === '&' || ch === '^' || ch === '_' || ch === '~') { stream.next(); return 'operator'; }
    const inMath = state.inMath !== 0 || state.mathEnvStack.length > 0;
    if (!inMath) {
      if (stream.eatWhile(/[^\\$%{}[\]&^_~]+/)) return null;
      stream.next();
      return null;
    }
    if (ch && ch >= '0' && ch <= '9') { stream.eatWhile(/[0-9.]/); return 'number'; }
    if (stream.eatWhile(/[^\\$%{}[\]&^_~0-9]+/)) return 'variableName';
    stream.next();
    return 'variableName';
  },
});

export const texlineHighlightStyle = HighlightStyle.define([
  { tag: t.variableName, class: 'tl-tok-code tl-tok-mathvar' },
  { tag: t.comment, class: 'tl-tok-comment' },
  { tag: t.strong, class: 'tl-tok-code tl-tok-delim' },
  { tag: t.heading, class: 'tl-tok-code tl-tok-heading' },
  { tag: t.typeName, class: 'tl-tok-code tl-tok-env' },
  { tag: t.meta, class: 'tl-tok-code tl-tok-preamble' },
  { tag: t.link, class: 'tl-tok-code tl-tok-ref' },
  { tag: t.keyword, class: 'tl-tok-code tl-tok-macro' },
  { tag: [t.bracket, t.operator], class: 'tl-tok-code tl-tok-scaffold' },
  { tag: t.number, class: 'tl-tok-code tl-tok-num' },
]);

export const texlineSyntaxExtension = [latexStreamLanguage, syntaxHighlighting(texlineHighlightStyle)];
