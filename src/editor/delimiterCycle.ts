import { EditorSelection, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { findMathAtCursor } from './mathPreview';

export interface DelimiterTier {
  id: 'bare' | 'big' | 'Big' | 'bigg' | 'Bigg' | 'auto';
  label: string;
  openPrefix: string;
  midPrefix: string;
  closePrefix: string;
}
export const DELIMITER_TIERS: DelimiterTier[] = [
  { id: 'bare', label: '( )', openPrefix: '', midPrefix: '', closePrefix: '' },
  { id: 'big', label: '\\bigl / \\bigr', openPrefix: '\\bigl', midPrefix: '\\bigm', closePrefix: '\\bigr' },
  { id: 'Big', label: '\\Bigl / \\Bigr', openPrefix: '\\Bigl', midPrefix: '\\Bigm', closePrefix: '\\Bigr' },
  { id: 'bigg', label: '\\biggl / \\biggr', openPrefix: '\\biggl', midPrefix: '\\biggm', closePrefix: '\\biggr' },
  { id: 'Bigg', label: '\\Biggl / \\Biggr', openPrefix: '\\Biggl', midPrefix: '\\Biggm', closePrefix: '\\Biggr' },
  { id: 'auto', label: '\\left / \\right', openPrefix: '\\left', midPrefix: '\\middle', closePrefix: '\\right' },
];

type Side = 'open' | 'close' | 'neutral' | 'middle';
interface DelimToken { side: Side; family: string; sym: string; tierIdx: number; from: number; to: number; }
export interface EnclosingDelimiterPair {
  open: DelimToken;
  close: DelimToken;
  middles: DelimToken[];
  tierIdx: number;
  family: string;
}

const SYM_INFO: Record<string, { side: Side; family: string }> = {
  '(': { side: 'open', family: 'paren' }, ')': { side: 'close', family: 'paren' },
  '[': { side: 'open', family: 'bracket' }, ']': { side: 'close', family: 'bracket' },
  '\\{': { side: 'open', family: 'brace' }, '\\}': { side: 'close', family: 'brace' },
  '\\langle': { side: 'open', family: 'angle' }, '\\rangle': { side: 'close', family: 'angle' },
  '\\lfloor': { side: 'open', family: 'floor' }, '\\rfloor': { side: 'close', family: 'floor' },
  '\\lceil': { side: 'open', family: 'ceil' }, '\\rceil': { side: 'close', family: 'ceil' },
  '\\lvert': { side: 'open', family: 'lvert' }, '\\rvert': { side: 'close', family: 'lvert' },
  '\\lVert': { side: 'open', family: 'lVert' }, '\\rVert': { side: 'close', family: 'lVert' },
  '|': { side: 'neutral', family: 'pipe' }, '\\|': { side: 'neutral', family: 'norm' },
};

const PREFIX_MAP: Record<string, { tierIdx: number; side: Side }> = {
  '\\bigl': { tierIdx: 1, side: 'open' }, '\\bigm': { tierIdx: 1, side: 'middle' }, '\\bigr': { tierIdx: 1, side: 'close' }, '\\big': { tierIdx: 1, side: 'neutral' },
  '\\Bigl': { tierIdx: 2, side: 'open' }, '\\Bigm': { tierIdx: 2, side: 'middle' }, '\\Bigr': { tierIdx: 2, side: 'close' }, '\\Big': { tierIdx: 2, side: 'neutral' },
  '\\biggl': { tierIdx: 3, side: 'open' }, '\\biggm': { tierIdx: 3, side: 'middle' }, '\\biggr': { tierIdx: 3, side: 'close' }, '\\bigg': { tierIdx: 3, side: 'neutral' },
  '\\Biggl': { tierIdx: 4, side: 'open' }, '\\Biggm': { tierIdx: 4, side: 'middle' }, '\\Biggr': { tierIdx: 4, side: 'close' }, '\\Bigg': { tierIdx: 4, side: 'neutral' },
  '\\left': { tierIdx: 5, side: 'open' }, '\\middle': { tierIdx: 5, side: 'middle' }, '\\right': { tierIdx: 5, side: 'close' },
};

const isEscaped = (s: string, idx: number) => { let bs = 0; for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++; return (bs & 1) === 1; };

function matchDelimSymbol(slice: string, pos: number, allowInvisibleDot = false) {
  if (pos >= slice.length) return null;
  const ch = slice[pos];
  if (allowInvisibleDot && ch === '.') return { sym: '.', len: 1, side: 'neutral' as Side, family: 'invisible' };
  if (ch in SYM_INFO) return { sym: ch, len: 1, ...SYM_INFO[ch] };
  if (ch === '\\' && pos + 1 < slice.length) {
    const two = slice.slice(pos, pos + 2);
    if (two in SYM_INFO) return { sym: two, len: 2, ...SYM_INFO[two] };
    if (/[a-zA-Z]/.test(slice[pos + 1])) {
      let j = pos + 1;
      while (j < slice.length && /[a-zA-Z]/.test(slice[j])) j++;
      const word = slice.slice(pos, j);
      if (word in SYM_INFO) return { sym: word, len: word.length, ...SYM_INFO[word] };
    }
  }
  return null;
}

function tokenizeDelimiters(docText: string, winStart: number, winEnd: number): DelimToken[] {
  const slice = docText.slice(winStart, winEnd), tokens: DelimToken[] = [];
  for (let i = 0; i < slice.length;) {
    const ch = slice[i];
    if (ch === '%' && !isEscaped(slice, i)) { const nl = slice.indexOf('\n', i); i = nl === -1 ? slice.length : nl + 1; continue; }
    if (ch === '\\' && i + 1 < slice.length && /[a-zA-Z]/.test(slice[i + 1]) && !isEscaped(slice, i)) {
      let j = i + 1; while (j < slice.length && /[a-zA-Z]/.test(slice[j])) j++;
      const ctrl = slice.slice(i, j);
      if (ctrl === '\\verb') {
        const delimPos = j + (slice[j] === '*' ? 1 : 0);
        const delim = slice[delimPos];
        if (delim && delim !== '\n') {
          const closePos = slice.indexOf(delim, delimPos + 1);
          const nlPos = slice.indexOf('\n', delimPos + 1);
          i = closePos >= 0 && (nlPos < 0 || closePos < nlPos) ? closePos + 1 : (nlPos < 0 ? slice.length : nlPos + 1);
          continue;
        }
      }
      const pref = PREFIX_MAP[ctrl];
      if (pref) {
        let k = j; while (k < slice.length && (slice[k] === ' ' || slice[k] === '\t')) k++;
        const allowDot = ctrl === '\\left' || ctrl === '\\right';
        const sm = matchDelimSymbol(slice, k, allowDot);
        if (sm) {
          const resolvedSide: Side = pref.side === 'middle'
            ? 'middle'
            : sm.side === 'neutral' && pref.side !== 'neutral'
              ? pref.side
              : sm.side;
          tokens.push({ side: resolvedSide, family: sm.family, sym: sm.sym, tierIdx: pref.tierIdx, from: winStart + i, to: winStart + k + sm.len });
          i = k + sm.len; continue;
        }
        i = j; continue;
      }
    }
    const bare = matchDelimSymbol(slice, i);
    if (bare) {
      // Skip TeX display/inline delimiters \[ \], \( \), and line-break optional spacing \\[6pt] / \\*[6pt].
      if ((bare.sym === '[' || bare.sym === ']' || bare.sym === '(' || bare.sym === ')') && i > 0 && slice[i - 1] === '\\' && !isEscaped(slice, i - 1)) { i++; continue; }
      if (bare.sym === '[' && i >= 2 && ((slice[i - 1] === '\\' && slice[i - 2] === '\\' && !isEscaped(slice, i - 2)) || (i >= 3 && slice[i - 1] === '*' && slice[i - 2] === '\\' && slice[i - 3] === '\\' && !isEscaped(slice, i - 3)))) {
        const closeBracket = slice.indexOf(']', i + 1);
        const nl = slice.indexOf('\n', i + 1);
        i = closeBracket >= 0 && (nl < 0 || closeBracket < nl) ? closeBracket + 1 : i + 1;
        continue;
      }
      tokens.push({ side: bare.side, family: bare.family, sym: bare.sym, tierIdx: 0, from: winStart + i, to: winStart + i + bare.len });
      i += bare.len; continue;
    }
    i++;
  }
  return tokens;
}

function isLikelyOpenerBeforeNeutral(docText: string, tokenStart: number, boundStart: number): boolean {
  for (let i = tokenStart - 1; i >= boundStart; i--) {
    const c = docText[i];
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') return '+-=<>:,;([{&^_$~'.includes(c);
  }
  return true;
}

export function findEnclosingDelimiterPair(docText: string, cursorPos: number): EnclosingDelimiterPair | null {
  const mathBlock = findMathAtCursor(docText, cursorPos);
  const winStart = mathBlock ? mathBlock.from : Math.max(0, cursorPos - 4000);
  const winEnd = mathBlock ? mathBlock.to : Math.min(docText.length, cursorPos + 4000);
  const stack: { token: DelimToken; middles: DelimToken[] }[] = [];
  const pairs: EnclosingDelimiterPair[] = [];

  for (const tok of tokenizeDelimiters(docText, winStart, winEnd)) {
    if (tok.side === 'middle') {
      if (stack.length > 0) stack[stack.length - 1].middles.push(tok);
      continue;
    }
    if (tok.side === 'open') {
      stack.push({ token: tok, middles: [] });
    } else if (tok.side === 'close') {
      for (let s = stack.length - 1; s >= 0; s--) {
        const openTok = stack[s].token;
        const familyMatch =
          openTok.family === tok.family ||
          (openTok.tierIdx === 5 && tok.tierIdx === 5 && (openTok.family === 'invisible' || tok.family === 'invisible'));
        if (familyMatch) {
          const popped = stack.splice(s, 1)[0];
          // Invisible \left. / \right. pairs cannot cycle to fixed-size \bigl/\bigr safely; skip cycling them.
          if (openTok.family !== 'invisible' && tok.family !== 'invisible') {
            pairs.push({ open: openTok, close: tok, middles: popped.middles, tierIdx: openTok.tierIdx, family: openTok.family });
          }
          break;
        }
      }
    } else {
      let matched = -1;
      if (!isLikelyOpenerBeforeNeutral(docText, tok.from, winStart)) {
        for (let s = stack.length - 1; s >= 0; s--) {
          const openTok = stack[s].token;
          if (openTok.family === tok.family && openTok.side === 'neutral') {
            const between = docText.slice(openTok.to, tok.from);
            if (!mathBlock && (between.includes('$') || between.includes('\\[') || between.includes('\\]'))) break;
            matched = s; break;
          }
        }
      }
      if (matched >= 0) {
        const popped = stack.splice(matched, 1)[0];
        pairs.push({ open: popped.token, close: tok, middles: popped.middles, tierIdx: popped.token.tierIdx, family: popped.token.family });
      } else {
        stack.push({ token: tok, middles: [] });
      }
    }
  }

  let best: EnclosingDelimiterPair | null = null, bestSpan = Infinity;
  for (const p of pairs) {
    if (cursorPos >= p.open.from && cursorPos <= p.close.to && p.close.to - p.open.from < bestSpan) {
      bestSpan = p.close.to - p.open.from;
      best = p;
    }
  }
  return best;
}

export function cycleLatexDelimiterSize(
  view: Pick<EditorView, 'state' | 'dispatch'>,
  direction: 1 | -1,
): { cycled: boolean; tierLabel: string } {
  const { state } = view, sel = state.selection.main;
  const anchorPos = sel.empty ? sel.head : Math.floor((sel.from + sel.to) / 2);
  const winStart = Math.max(0, Math.min(sel.from, anchorPos) - 5000);
  const winEnd = Math.min(state.doc.length, Math.max(sel.to, anchorPos) + 5000);
  const slice = state.doc.sliceString(winStart, winEnd);
  const localPair = findEnclosingDelimiterPair(slice, anchorPos - winStart)
    || (!sel.empty ? findEnclosingDelimiterPair(slice, sel.from - winStart) : null);
  if (!localPair) return { cycled: false, tierLabel: '' };
  const tier = DELIMITER_TIERS[(localPair.tierIdx + direction + DELIMITER_TIERS.length) % DELIMITER_TIERS.length];
  const specs: { from: number; to: number; insert: string }[] = [
    { from: winStart + localPair.open.from, to: winStart + localPair.open.to, insert: `${tier.openPrefix}${localPair.open.sym}` },
    ...localPair.middles.map((mid) => ({
      from: winStart + mid.from,
      to: winStart + mid.to,
      insert: `${tier.midPrefix}${mid.sym}`,
    })),
    { from: winStart + localPair.close.from, to: winStart + localPair.close.to, insert: `${tier.closePrefix}${localPair.close.sym}` },
  ];
  const changes = state.changes(specs);
  view.dispatch({
    changes,
    selection: EditorSelection.range(changes.mapPos(sel.anchor, 1), changes.mapPos(sel.head, 1)),
    annotations: [Transaction.userEvent.of('input.delimiterCycle'), isolateHistory.of('full')],
  });
  return { cycled: true, tierLabel: tier.label };
}
