import { maskRefactorTex } from '../collaboration/bibRenameScan';
import { group, refCommand, spaces } from '../paperMap/texScan';

export interface LabelRefOccurrence {
  filePath: string;
  relPath: string;
  line: number;
  from: number;
  to: number;
  cmd: string;
  lineText: string;
}

export function isValidLabelKey(key: string): boolean {
  return /^[\p{L}\p{M}\p{N}_:+.()/=-]{1,192}$/u.test(key);
}

interface KeySpan {
  cmd: string;
  key: string;
  from: number;
  to: number;
  commandStart: number;
  commandEnd: number;
}

/** Keep macro definitions in the write scan. A reader can safely skip some
 * unresolved dependencies, but a partially renamed project cannot. */
export function labelTokens(source: string, block: (at: number) => never) {
  const masked = maskRefactorTex(source, block);
  const spans: KeySpan[] = [];
  const commands = /\\([A-Za-z@]+)\*?|\\[^\r\n]/g;
  let m;
  while ((m = commands.exec(masked))) {
    const name = m[1];
    if (!name || (name !== 'label' && !refCommand.test(name) &&
        !/^(?:[vV]pagerefrange|lcnameCref|nameCref)$/.test(name))) continue;
    let at = spaces(masked, commands.lastIndex);
    const hyperlink = name === 'hyperref';
    if (hyperlink && masked[at] !== '[') block(at);
    if (!hyperlink) {
      if (masked[at] === '*') at = spaces(masked, at + 1);
      for (let i = 0; i < 2 && masked[at] === '['; ++i)
        at = spaces(masked, group(masked, at, '[')?.end ?? block(at));
    }
    const start = spans.length;
    for (let i = 0; i < (name.endsWith('range') ? 2 : 1); ++i) {
      const arg = group(masked, at, hyperlink ? '[' : '{', 65536) ?? block(at);
      let cursor = arg.start + 1;
      if (arg.text.includes(',') && !/^(?:[cC](?:page)?ref|labelc(?:page)?ref)$/.test(name)) block(cursor);
      for (const part of arg.text.split(',')) {
        const key = part.trim(), from = cursor + part.length - part.trimStart().length;
        if (!isValidLabelKey(key) || !source.startsWith(key, from) || spans.length >= 100000) block(cursor);
        spans.push({ cmd: m[0].slice(1), key, from, to: from + key.length, commandStart: m.index, commandEnd: arg.end });
        cursor += part.length + 1;
      }
      at = arg.end;
    }
    for (let i = start; i < spans.length; i++) spans[i].commandEnd = at;
    // Inspect nested references within optional notes as well.
  }
  return { masked, spans: spans.sort((a, b) => a.from - b.from) };
}

function tokens(source: string) {
  try {
    return labelTokens(source, () => { throw new Error('Unresolved label'); }).spans;
  } catch { return []; }
}

export function extractLabelAtCursor(text: string, col: number): string {
  const spans = tokens(text).filter(s => col >= s.commandStart && col <= s.commandEnd);
  return spans.find(s => col >= s.from && col <= s.to)?.key ??
    spans.find(s => col <= s.to)?.key ?? spans.at(-1)?.key ?? '';
}

export function findLabelOccurrencesInText(
  text: string,
  targetKey: string,
  filePath: string,
  relPath: string,
): LabelRefOccurrence[] {
  if (!isValidLabelKey(targetKey)) return [];
  const hits: LabelRefOccurrence[] = [];
  let line = 1, start = 0, next = text.indexOf('\n');
  for (const s of tokens(text)) {
    if (s.key !== targetKey) continue;
    while (next >= 0 && next < s.from) { line++; start = next + 1; next = text.indexOf('\n', start); }
    const left = Math.max(start, s.from - 128);
    const right = Math.min(next === -1 ? text.length : next, s.to + 128);
    hits.push({ filePath, relPath, line, from: s.from, to: s.to, cmd: s.cmd, lineText: text.slice(left, right).trim() });
  }
  return hits;
}

export function applyOccurrencesToText(text: string, hits: LabelRefOccurrence[], newKey: string, expectedOldKey?: string): string | null {
  if (!hits.length) return text;
  if (!isValidLabelKey(newKey)) return null;
  const actual = tokens(text);
  const oldKey = expectedOldKey ?? text.slice(hits[0].from, hits[0].to);
  const expected = actual.filter(s => s.key === oldKey);
  if (hits.length !== expected.length || (oldKey !== newKey && actual.some(s => s.key === newKey))) return null;
  const sorted = hits.slice().sort((a, b) => a.from - b.from);
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < sorted.length; ++i) {
    const h = sorted[i], s = expected[i];
    if (h.from !== s.from || h.to !== s.to || h.cmd !== s.cmd || h.from < pos) return null;
    out.push(text.slice(pos, h.from), newKey);
    pos = h.to;
  }
  out.push(text.slice(pos));
  const result = out.join('');
  const verified = tokens(result);
  if (verified.length !== actual.length || verified.some((s, i) =>
    s.cmd !== actual[i].cmd || s.key !== (actual[i].key === oldKey ? newKey : actual[i].key))) return null;
  return result;
}
