import type { EditorState, Text } from '@codemirror/state';
import type { LineDiffSummary } from '../features/collaboration/hunkDiff';

// A line hunk normally owns its trailing newline. At EOF it owns the
// preceding one instead, including the case of a newly added final newline.
export function externalChangeSet(state: EditorState, next: Text, diff: LineDiffSummary) {
  const doc = state.doc;
  const start = (text: Text, i: number) => i < text.lines ? text.line(i + 1).from : text.length;
  const changes = state.changes(diff.hunks.map(h => {
    const last = h.baseToIdx === diff.baseLines.length && h.nextToIdx === diff.nextLines.length;
    let from = last && h.baseFromIdx ? doc.line(h.baseFromIdx).to : start(doc, h.baseFromIdx);
    let a = last && h.nextFromIdx ? next.line(h.nextFromIdx).to : start(next, h.nextFromIdx);
    let to = start(doc, h.baseToIdx), b = start(next, h.nextToIdx);
    // Don't replace the whole line around the caret for a small text edit.
    if (h.baseCount === 1 && h.nextCount === 1) {
      const left = doc.sliceString(from, to), right = next.sliceString(a, b);
      let i = 0, j = 0;
      while (i < left.length && i < right.length && left[i] === right[i]) i++;
      while (j < left.length - i && j < right.length - i &&
             left[left.length - 1 - j] === right[right.length - 1 - j]) j++;
      if (i && /[\uD800-\uDBFF]/.test(left[i - 1])) i--;
      if (j && /[\uDC00-\uDFFF]/.test(left[left.length - j])) j--;
      from += i; a += i; to -= j; b -= j;
    }
    return { from, to, insert: next.slice(a, b) };
  }));
  // The bytes read from disk remain authoritative, even for a malformed or
  // approximate alignment. Never mark a partial patch as saved.
  return changes.apply(doc).eq(next) ? changes : state.changes({ from: 0, to: doc.length, insert: next });
}
