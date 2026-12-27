import { invertedEffects } from '@codemirror/commands';
import { ChangeSet, EditorState, StateEffect, StateField, Text, Transaction, type Extension, type TextIterator } from '@codemirror/state';

// Editor offsets are always UTF-16 with LF. Keep the disk spelling separately.
// A uniform manuscript needs one separator. For mixed files the immutable rope
// contains one letter per separator, never the manuscript text. Its empty final
// line makes every splice land at offset 2 * (lineNumber - 1).
const endings = ['\n', '\r\n', '\r'] as const;
type Separator = typeof endings[number];
export type SourceBreaks = { readonly preferred: Separator; readonly mixed?: Text; readonly epoch?: symbol };
const lf: SourceBreaks = { preferred: '\n' };
const restore = StateEffect.define<SourceBreaks>();
const disk = StateEffect.define<SourceBreaks>();
const formatOnly = StateEffect.define<SourceBreaks>();

export function readSourceBreaks(raw: string): SourceBreaks {
  if (!raw.includes('\r')) return lf;
  const counts = [0, 0, 0];
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 13) {
      if (raw.charCodeAt(i + 1) === 10) { counts[1]++; i++; }
      else counts[2]++;
    } else if (raw.charCodeAt(i) === 10) counts[0]++;
  }
  const preferred = endings[counts.indexOf(Math.max(...counts))];
  if (counts.filter(Boolean).length === 1) return { preferred };
  const tags: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 13) {
      if (raw.charCodeAt(i + 1) === 10) { tags.push('1'); i++; }
      else tags.push('2');
    } else if (raw.charCodeAt(i) === 10) tags.push('0');
  }
  tags.push('');
  return { preferred, mixed: Text.of(tags) };
}

function equalBreaks(a: TextIterator, b: TextIterator, limit: number): number {
  let n = 0;
  while (n < limit && !a.next().done && !b.next().done && a.value === b.value)
    if (a.lineBreak) n++;
  return n;
}

function updated(source: SourceBreaks, old: Text, changes: ChangeSet): SourceBreaks {
  if (!source.mixed || changes.empty) return source;
  let map = source.mixed, delta = 0;
  changes.iterChanges((from, to, _a, _b, inserted) => {
    if (from === to && inserted.lines === 1) return;
    const start = old.lineAt(from).number - 1;
    const removed = old.lineAt(to).number - 1 - start;
    const add = inserted.lines - 1;
    if (removed === add) return;
    // Some formatting commands replace an entire region for a small change.
    // Walk matching edges without materializing either manuscript as a string.
    const keep = Math.min(removed, add);
    const prefix = keep && equalBreaks(old.iterRange(from, to), inserted.iter(), keep);
    const suffix = keep > prefix
      ? equalBreaks(old.iterRange(to, from), inserted.iter(-1), keep - prefix) : 0;
    const extra = Array<string>(add - keep).fill(String(endings.indexOf(source.preferred)));
    extra.push('');
    map = map.replace(2 * (start + delta + keep - suffix), 2 * (start + delta + removed - suffix), Text.of(extra));
    delta += add - removed;
  }, true);
  return map === source.mixed ? source : { ...source, mixed: map };
}

export const sourceBreaks = StateField.define<SourceBreaks>({
  create: () => lf,
  update(value, tr) {
    // CM composes consecutive typing events in reverse order on undo.
    for (let i = tr.effects.length - 1; i >= 0; i--) {
      const e = tr.effects[i];
      if (e.is(formatOnly)) {
        const next = e.value;
        if (value.preferred === next.preferred && (value.mixed === next.mixed ||
            (value.mixed && next.mixed && value.mixed.eq(next.mixed)))) return value;
        // A format-only disk update has no corresponding text history item.
        // Earlier undos must not put the superseded separators back.
        return { ...next, epoch: Symbol() };
      }
      if (e.is(disk)) return { ...e.value, epoch: value.epoch };
      if (e.is(restore) && value.epoch === e.value.epoch &&
          (!e.value.mixed || e.value.mixed.lines === tr.newDoc.lines)) return e.value;
    }
    return updated(value, tr.startState.doc, tr.changes);
  },
});

const invertBreaks = invertedEffects.of(tr => {
  if (!tr.docChanged) return [];
  const before = tr.startState.field(sourceBreaks);
  const explicit = tr.effects.some(e => e.is(disk) || (e.is(restore) && e.value.epoch === before.epoch));
  if (!explicit && !before.mixed) return [];
  if (!explicit && tr.newDoc.lines === tr.startState.doc.lines) {
    let count = 0;
    tr.changes.iterChangedRanges(() => { count++; }, true);
    if (count <= 1) return [];
  }
  return [restore.of(before)];
});

export function sourceBytesExtension(raw: string): Extension {
  const value = readSourceBreaks(raw);
  return [sourceBreaks.init(() => value), invertBreaks];
}

export const diskBreaks = (raw: string) => disk.of(readSourceBreaks(raw));
export const syncDiskBreaks = (raw: string) => ({
  effects: formatOnly.of(readSourceBreaks(raw)), annotations: Transaction.addToHistory.of(false),
});

export function sourceBytes(doc: Text, breaks: SourceBreaks): string {
  if (!breaks.mixed) return doc.sliceString(0, doc.length, breaks.preferred);
  if (breaks.mixed.lines !== doc.lines) throw new Error('SOURCE_BREAK_MISMATCH');
  const tags = breaks.mixed.iterLines();
  let previous = '';
  let last = 0;
  return doc.toString().replace(/\n/g, (_, at: number) => {
    const sep = endings[Number(tags.next().value)];
    // Removing all text between a bare CR and LF would fuse two physical
    // breaks into one. Spell the second as CRLF so the empty line survives.
    const actual = previous === '\r' && sep === '\n' && at === last + 1 ? '\r\n' : sep;
    previous = actual;
    last = at;
    return actual;
  });
}

export function agentSourceBytes(state: EditorState, edits: readonly { from: number; to: number; replacement: string }[]) {
  const breaks = state.field(sourceBreaks);
  const changes = state.changes(edits.map(e => ({ from: e.from, to: e.to, insert: e.replacement })));
  return {
    before: sourceBytes(state.doc, breaks),
    after: sourceBytes(changes.apply(state.doc), updated(breaks, state.doc, changes)),
  };
}

// Native textareas (e.g. Git's manual resolution) expose LF even when the
// working tree has CRLF. The caller carries the BOM outside the text value.
export function formatLikeDisk(raw: string, normalized: string): string {
  const text = normalized.includes('\r') ? normalized.replace(/\r\n?/g, '\n') : normalized;
  const breaks = readSourceBreaks(raw);
  if (!breaks.mixed) return breaks.preferred === '\n' ? text : text.replace(/\n/g, breaks.preferred);
  const old = Text.of(raw.split(/\r\n?|\n/)), doc = Text.of(text.split('\n'));
  const changes = ChangeSet.of({ from: 0, to: old.length, insert: doc }, old.length);
  return sourceBytes(doc, updated(breaks, old, changes));
}
