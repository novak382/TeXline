import { bridge } from '../../bridge/nativeBridge';
import { validSourceText } from '../../editor/sourceRanges';

export interface Rewrite {
  from: number;
  to: number;
  expectedOriginal: string;
  replacement: string;
}

function difference(input: string, output: string, offset: number): Rewrite {
  const shared = Math.min(input.length, output.length);
  let start = 0, end = 0;
  while (start < shared && input[start] === output[start]) start++;
  if (start && /[\uD800-\uDBFF]/.test(input[start - 1])) start--;
  while (end < shared - start && input[input.length - end - 1] === output[output.length - end - 1]) end++;
  if (end && /[\uDC00-\uDFFF]/.test(input[input.length - end])) end--;
  return {
    from: offset + start, to: offset + input.length - end,
    expectedOriginal: input.slice(start, input.length - end),
    replacement: output.slice(start, output.length - end),
  };
}

/** Keep unchanged lines out of CodeMirror's change set. This also keeps
 * their native line endings and the positions of unrelated review marks. */
export function sourceRewrites(input: string, output: string, offset = 0): Rewrite[] {
  if (input === output) return [];
  const result: Rewrite[] = [];
  let i = 0, j = 0;
  for (;;) {
    const a = input.indexOf('\n', i), b = output.indexOf('\n', j);
    if ((a === -1) !== (b === -1)) return [difference(input, output, offset)];
    const before = input.slice(i, a < 0 ? input.length : a);
    const after = output.slice(j, b < 0 ? output.length : b);
    if (before !== after) result.push(difference(before, after, offset + i));
    if (a < 0) return result;
    i = a + 1;
    j = b + 1;
  }
}

export function filterOutput(source: string, stdout: string) {
  if (!validSourceText(stdout) || stdout.includes('\uFFFD') || (!stdout.trim() && source.trim())) return null;
  const output = stdout.replace(/\r\n?/g, '\n');
  return output.startsWith('\uFEFF') && !source.startsWith('\uFEFF') ? null : output;
}

export async function diskMatches(path: string, hash: string, current: () => boolean) {
  if (!current()) return false;
  if (!path || !bridge.isNative) return true;
  if (!hash) return false;
  const read = await bridge.invoke('file.read', { path }).catch(() => null);
  return current() && read?.sha256 === hash;
}
