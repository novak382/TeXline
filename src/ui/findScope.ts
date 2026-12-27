import type { SearchQuery } from '@codemirror/search';
import type { ChangeDesc, EditorState, Text } from '@codemirror/state';
import type { OpenBuffer } from '../main';

export type FindScope = 'selection' | 'section' | 'slide' | 'preamble' | 'file' | 'all';
export interface FindRange { from: number; to: number }
export interface FindTarget extends FindRange { state: EditorState; buffer?: OpenBuffer; active: boolean }
export interface FindHit extends FindRange { precise: boolean; match?: RegExpExecArray }
export interface LocatedHit { hit: FindHit; target: FindTarget }

export function lineRange(doc: Text, first: number, last: number): FindRange | undefined {
  if (first < 1 || first > doc.lines || last < first) return;
  return { from: doc.line(first).from, to: doc.line(Math.min(doc.lines, last)).to };
}

export function remap(range: FindRange, changes: ChangeDesc): FindRange {
  return { from: changes.mapPos(range.from, -1), to: changes.mapPos(range.to, 1) };
}

export function intersection(a: FindRange, b: FindRange): FindRange | undefined {
  const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
  return from < to ? { from, to } : undefined;
}

// Counting, navigation and both replacements consume the same bounded matches.
// Never scan an unbounded suffix just to check the starting offset afterwards.
export function* matches(target: FindTarget, query: SearchQuery): Generator<FindHit> {
  const { state, from, to } = target;
  if (!query.valid || from >= to || from < 0 || to > state.doc.length) return;
  if (to - from > 200000 && !query.regexp && !query.wholeWord && query.literal) {
    const raw = state.doc.sliceString(from, to);
    const hay = query.caseSensitive ? raw : raw.toLowerCase();
    const needle = query.caseSensitive ? query.search : query.search.toLowerCase();
    if (hay.length === raw.length && needle.length === query.search.length) {
      for (let pos = 0; ;) {
        const index = hay.indexOf(needle, pos);
        if (index < 0) return;
        pos = index + needle.length;
        yield { from: from + index, to: from + pos, precise: true };
      }
    }
  }
  const cursor = query.getCursor(state, from, to);
  for (let item = cursor.next(); !item.done; item = cursor.next()) {
    const match = item.value as FindHit;
    if (match.from >= from && match.to <= to) yield match;
  }
}

export function replacement(query: SearchQuery, hit: FindHit): string {
  if (!query.regexp || !hit.match) return query.replace;
  const capture = hit.match;
  const text = query.replace.replace(/\\([nrt\\])/g, (_, v) => v === 'n' ? '\n' : v === 't' ? '\t' : v === 'r' ? '\r' : '\\');
  return text.replace(/\$([$&]|\d+)/g, (token, name: string) => {
    if (name === '&') return capture[0];
    if (name === '$') return '$';
    for (let i = name.length; i > 0; i--) {
      const n = Number(name.slice(0, i));
      if (n > 0 && n < capture.length) return (capture[n] ?? '') + name.slice(i);
    }
    return token;
  });
}

export function navigate(targets: FindTarget[], query: SearchQuery, backwards: boolean): LocatedHit | undefined {
  const active = targets.findIndex(t => t.active);
  if (active < 0) return;
  const selection = targets[active].state.selection.main;
  let wrap: LocatedHit | undefined;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[(active + (backwards ? -i : i) + targets.length) % targets.length];
    let prior: LocatedHit | undefined;
    for (const hit of matches(target, query)) {
      if (!i) {
        if (!wrap || backwards) wrap = { target, hit };
        if (selection.from === hit.from && selection.to === hit.to) continue;
        if (backwards ? hit.to > selection.from : hit.from < selection.to) continue;
      }
      if (!backwards) return { target, hit };
      prior = { target, hit };
    }
    if (prior) return prior;
  }
  return wrap;
}

export function matchCount(targets: FindTarget[], query: SearchQuery): { current: number; total: number; capped: boolean } {
  let current = 0, total = 0, firstLater = 0, pastActive = false;
  for (const target of targets) {
    const sel = target.state.selection.main;
    for (const hit of matches(target, query)) {
      if (total === 2000) return { current: current || firstLater, total, capped: true };
      total++;
      if (target.active && hit.from <= sel.from && sel.from < hit.to) current = total;
      if (!firstLater && (pastActive || target.active && hit.from >= sel.from)) firstLater = total;
    }
    if (target.active) pastActive = true;
  }
  return { current: current || firstLater || 1, total, capped: false };
}
