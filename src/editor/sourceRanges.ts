import type { Text } from '@codemirror/state';

interface SourceEdit {
  from: number;
  to: number;
  replacement: string;
  oldText?: string;
  expectedOriginal?: string;
}

export function validSourceText(text: string): boolean {
  // A lone UTF-16 surrogate would turn into U+FFFD on UTF-8 serialization.
  return typeof text === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(text);
}

// Validate against one snapshot, before creating any changes or review items.
// Different insertions at the same boundary have no inherent ordering.
export function checkedSourceEdits<T extends SourceEdit>(doc: Text | string, edits: readonly T[]): T[] | null {
  const slice = (a: number, b: number) => typeof doc === 'string' ? doc.slice(a, b) : doc.sliceString(a, b);
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
  const result: T[] = [];
  let last: T | undefined;
  for (const item of sorted) {
    const { from, to, replacement } = item;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > doc.length ||
        !validSourceText(replacement) || (last && (from < last.to || from === last.from))) return null;
    const old = slice(from, to);
    if (!validSourceText(old) || (from === to && from > 0 && from < doc.length && /[\uD800-\uDBFF]/.test(slice(from - 1, from)))) return null;
    if ((item.oldText !== undefined && old !== item.oldText) ||
        (item.expectedOriginal !== undefined && old !== item.expectedOriginal)) return null;
    if (old !== replacement.replace(/\r\n?/g, '\n')) result.push(item);
    last = item;
  }
  return result;
}
