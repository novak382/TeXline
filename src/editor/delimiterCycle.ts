import { EditorSelection, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { findMathAtCursor } from './mathPreview';

export interface DelimiterTier { id: 'bare' | 'big' | 'Big' | 'bigg' | 'Bigg' | 'auto'; label: string; openPrefix: string; closePrefix: string; }
export const DELIMITER_TIERS: DelimiterTier[] = [
  { id: 'bare', label: '( )', openPrefix: '', closePrefix: '' },
  { id: 'big', label: '\\bigl / \\bigr', openPrefix: '\\bigl', closePrefix: '\\bigr' },
  { id: 'Big', label: '\\Bigl / \\Bigr', openPrefix: '\\Bigl', closePrefix: '\\Bigr' },
  { id: 'bigg', label: '\\biggl / \\biggr', openPrefix: '\\biggl', closePrefix: '\\biggr' },
  { id: 'Bigg', label: '\\Biggl / \\Biggr', openPrefix: '\\Biggl', closePrefix: '\\Biggr' },
  { id: 'auto', label: '\\left / \\right', openPrefix: '\\left', closePrefix: '\\right' },
];

type Side = 'open' | 'close' | 'neutral';
interface DelimToken { side: Side; family: string; sym: string; tierIdx: number; from: number; to: number; }
export interface EnclosingDelimiterPair { open: DelimToken; close: DelimToken; tierIdx: number; family: string; }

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
  '\\bigl': { tierIdx: 1, side: 'open' }, '\\bigr': { tierIdx: 1, side: 'close' }, '\\big': { tierIdx: 1, side: 'neutral' },
  '\\Bigl': { tierIdx: 2, side: 'open' }, '\\Bigr': { tierIdx: 2, side: 'close' }, '\\Big': { tierIdx: 2, side: 'neutral' },
  '\\biggl': { tierIdx: 3, side: 'open' }, '\\biggr': { tierIdx: 3, side: 'close' }, '\\bigg': { tierIdx: 3, side: 'neutral' },
  '\\Biggl': { tierIdx: 4, side: 'open' }, '\\Biggr': { tierIdx: 4, side: 'close' }, '\\Bigg': { tierIdx: 4, side: 'neutral' },
  '\\left': { tierIdx: 5, side: 'open' }, '\\right': { tierIdx: 5, side: 'close' },
};

const isEscaped = (s: string, idx: number) => { let bs = 0; for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++; return (bs & 1) === 1; };

function matchDelimSymbol(slice: string, pos: number) {
  if (pos >= slice.length) return null;
  const ch = slice[pos];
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
    if (ch === '\\' && i + 1 < slice.length && /[a-zA-Z]/.test(slice[i + 1])) {
      let j = i + 1; while (j < slice.length && /[a-zA-Z]/.test(slice[j])) j++;
      const pref = PREFIX_MAP[slice.slice(i, j)];
      if (pref) {
        let k = j; while (k < slice.length && (slice[k] === ' ' || slice[k] === '\t')) k++;
        const sm = matchDelimSymbol(slice, k);
        if (sm) {
          tokens.push({ side: sm.side === 'neutral' && pref.side !== 'neutral' ? pref.side : sm.side, family: sm.family, sym: sm.sym, tierIdx: pref.tierIdx, from: winStart + i, to: winStart + k + sm.len });
          i = k + sm.len; continue;
        }
        i = j; continue;
      }
    }
    const bare = matchDelimSymbol(slice, i);
    if (bare) {
      if ((bare.sym === '[' || bare.sym === ']' || bare.sym === '(' || bare.sym === ')') && i > 0 && slice[i - 1] === '\\' && !isEscaped(slice, i - 1)) { i++; continue; }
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
  const stack: DelimToken[] = [], pairs: EnclosingDelimiterPair[] = [];
  for (const tok of tokenizeDelimiters(docText, winStart, winEnd)) {
    if (tok.side === 'open') stack.push(tok);
    else if (tok.side === 'close') {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].family === tok.family) { pairs.push({ open: stack.splice(s, 1)[0], close: tok, tierIdx: 0, family: tok.family }); pairs[pairs.length - 1].tierIdx = pairs[pairs.length - 1].open.tierIdx; break; }
      }
    } else {
      let matched = -1;
      if (!isLikelyOpenerBeforeNeutral(docText, tok.from, winStart)) {
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].family === tok.family && stack[s].side === 'neutral') {
            const between = docText.slice(stack[s].to, tok.from);
            if (!mathBlock && (between.includes('$') || between.includes('\\[') || between.includes('\\]'))) break;
            matched = s; break;
          }
        }
      }
      if (matched >= 0) { const open = stack.splice(matched, 1)[0]; pairs.push({ open, close: tok, tierIdx: open.tierIdx, family: open.family }); }
      else stack.push(tok);
    }
  }
  let best: EnclosingDelimiterPair | null = null, bestSpan = Infinity;
  for (const p of pairs) {
    if (cursorPos >= p.open.from && cursorPos <= p.close.to && p.close.to - p.open.from < bestSpan) { bestSpan = p.close.to - p.open.from; best = p; }
  }
  return best;
}

export function cycleLatexDelimiterSize(view: EditorView, direction: 1 | -1): { cycled: boolean; tierLabel: string } {
  const { state } = view, sel = state.selection.main;
  const anchorPos = sel.empty ? sel.head : Math.floor((sel.from + sel.to) / 2);
  const winStart = Math.max(0, Math.min(sel.from, anchorPos) - 5000);
  const winEnd = Math.min(state.doc.length, Math.max(sel.to, anchorPos) + 5000);
  const slice = state.doc.sliceString(winStart, winEnd);
  const localPair = findEnclosingDelimiterPair(slice, anchorPos - winStart)
    || (!sel.empty ? findEnclosingDelimiterPair(slice, sel.from - winStart) : null);
  if (!localPair) return { cycled: false, tierLabel: '' };
  const openFrom = winStart + localPair.open.from, openTo = winStart + localPair.open.to;
  const closeFrom = winStart + localPair.close.from, closeTo = winStart + localPair.close.to;
  const tier = DELIMITER_TIERS[(localPair.tierIdx + direction + DELIMITER_TIERS.length) % DELIMITER_TIERS.length];
  const changes = state.changes([
    { from: openFrom, to: openTo, insert: `${tier.openPrefix}${localPair.open.sym}` },
    { from: closeFrom, to: closeTo, insert: `${tier.closePrefix}${localPair.close.sym}` },
  ]);
  view.dispatch({
    changes,
    selection: EditorSelection.range(changes.mapPos(sel.anchor, 1), changes.mapPos(sel.head, 1)),
    annotations: [Transaction.userEvent.of('input.delimiterCycle'), isolateHistory.of('full')],
  });
  return { cycled: true, tierLabel: tier.label };
}
