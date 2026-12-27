import { visitBibliography, type BibEntry } from './bibEntry';
import { identifiers } from './bibSource';

type LibraryIssue = { problem: 'duplicate' | 'missing'; key: string } |
  { problem: 'unreadable' | 'identity' | 'stale' };
type Library = { content: string; sha?: string } | { entries: readonly BibEntry[] };

// Verify selected keys at the point of use. A key from a different library
// does not become the selected key just because its spelling matches.
export async function checkLibraries(
  files: readonly string[], selected: ReadonlyMap<string, string>, ids: ReadonlySet<string>,
  read: (path: string) => Promise<Library | null>, stamps = new Map<string, string>(),
): Promise<LibraryIssue | undefined> {
  if (!files.length || files.length > 64) return { problem: 'unreadable' };
  const keys = new Map<string, string>(), seen = new Set<string>(), foundIds = new Set<string>();
  for (const key of selected.keys()) {
    if (keys.has(key.toLowerCase())) return { problem: 'duplicate', key };
    keys.set(key.toLowerCase(), key);
  }
  let units = 0;
  for (const path of files) {
    const library = await read(path);
    if (!library) return { problem: 'unreadable' };
    let issue: LibraryIssue | undefined;
    const visit = (entry: BibEntry) => {
      if (issue) return;
      const key = keys.get(entry.key.toLowerCase());
      if (key !== undefined) {
        if (key !== entry.key || seen.has(key) || selected.get(key) !== path) {
          issue = { problem: 'duplicate', key };
          return;
        }
        seen.add(key);
      }
      if (entry.fields.ids && !entry.expressions?.has('ids')) {
        for (const alias of entry.fields.ids.split(',')) {
          const conflict = keys.get(alias.trim().toLowerCase());
          if (conflict !== undefined) { issue = { problem: 'duplicate', key: conflict }; return; }
        }
      }
      if (!ids.size) return;
      for (const id of identifiers(entry)) {
        if (!ids.has(id)) continue;
        if (foundIds.has(id)) { issue = { problem: 'identity' }; return; }
        foundIds.add(id);
      }
    };
    if ('entries' in library) library.entries.forEach(visit);
    else {
      if (stamps.has(path) && stamps.get(path) !== library.sha) return { problem: 'stale' };
      units += library.content.length;
      if (units > 16_000_000 || /[\0\ufffd]/.test(library.content) || !visitBibliography(library.content, visit)) {
        return { problem: 'unreadable' };
      }
    }
    if (issue) return issue;
  }
  for (const key of selected.keys()) {
    if (!seen.has(key)) return { problem: 'missing', key };
  }
}

// Only keep one inverse fragment while the dialog stays on this file.
// Slice views must not keep a second full .bib alive.
export function bibliographyInverse(before: string, after: string) {
  let head = 0, tail = 0;
  const length = Math.min(before.length, after.length);
  while (head < length && before[head] === after[head]) head++;
  while (tail < length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const text = before.slice(head, before.length - tail);
  return { from: head, to: after.length - tail, text: (' ' + text).slice(1) };
}
