import { RenameBlocked, slashPath } from '../collaboration/bibRenamePlan';
import { group, magicRootPath, parseTexInclude, spaces, texIncludeName } from '../paperMap/texScan';
import { isValidLabelKey, labelTokens } from './labelRefactor';

interface Target {
  filePath: string;
  text: string;
  spans: Array<{ from: number; to: number; cmd: string; line: number; column: number }>;
}

export function verifyLabelTarget(file: Target, result: string, oldKey: string, replacement: string) {
  const next = labelTokens(result, () => { throw new RenameBlocked('changed'); });
  let cursor = 0, delta = 0, count = 0;
  for (const token of next.spans) {
    if (token.key === oldKey) throw new RenameBlocked('changed');
    if (token.key !== replacement) continue;
    const expected = file.spans[count++];
    if (!expected || expected.cmd !== token.cmd || expected.from + delta !== token.from ||
        file.text.slice(cursor, expected.from) !== result.slice(cursor + delta, token.from) ||
        file.text.slice(expected.from, expected.to) !== oldKey) throw new RenameBlocked('changed');
    cursor = expected.to;
    delta += replacement.length - oldKey.length;
  }
  if (count !== file.spans.length || file.text.slice(cursor) !== result.slice(cursor + delta)) throw new RenameBlocked('changed');
}

export async function labelProject(root: string, oldKey: string, read: (file: string) => Promise<string>) {
  root = slashPath(root);
  const dir = root.slice(0, root.lastIndexOf('/') + 1);
  if (!isValidLabelKey(oldKey)) throw new RenameBlocked('invalid');
  if (!/^(?:[a-zA-Z]:)?\/[^/].*\.(?:tex|ltx)$/i.test(root) || !dir) throw new RenameBlocked('root');
  const files = new Map([[root, '']]);
  const seen = new Set<string>();
  const targets: Target[] = [], keys = new Set<string>();
  let count = 0, size = 0, definitions = 0;
  for (const [filePath, prefix] of files) {
    const normalized = filePath.toLowerCase();
    if (seen.has(normalized)) throw new RenameBlocked('ambiguous');
    seen.add(normalized);
    const text = await read(filePath);
    if ((size += text.length) > 16_000_000) throw new RenameBlocked('limit');
    const file: Target = { filePath, text, spans: [] };
    const block = (at: number): never => { throw new RenameBlocked('complex').at(file, at); };
    if (/^[ \t]*%[ \t]*![ \t]*tex[ \t]+root[ \t]*=/im.test(text.slice(0, 8192)) &&
        magicRootPath(filePath, text) !== root) throw new RenameBlocked('root');
    const { masked, spans } = labelTokens(text, block);
    const commands = /\\([a-zA-Z@]+)\*?|\\[^\r\n]/g;
    const known = new Set(spans.map(s => s.from));
    let main = false;
    let match;
    while ((match = commands.exec(masked))) {
      const name = match[1];
      if (!name) continue;
      if (name === 'documentclass' || (name === 'begin' && group(masked, commands.lastIndex)?.text === 'document')) main = true;
      if (/^(?:InputIfFileExists|externaldocument|catcode|csname|scantokens|includegraphicsfrom|importfrom|zlabel|zref|zref@extractdefault|import@path)$/.test(name))
        block(match.index);
      if (/(?:ref|label)/i.test(name) && name !== 'hyperref') {
        let at = spaces(masked, commands.lastIndex);
        for (let i = 0; i < 3 && masked[at] === '['; i++) at = spaces(masked, group(masked, at, '[')?.end ?? block(at));
        if (masked[at] === '{') {
          const part = group(masked, at, '{', 65536) ?? block(at);
          const start = spaces(masked, part.start + 1);
          if (!known.has(start) && part.text.split(',').some(x => x.trim() === oldKey)) block(start);
        }
      }
      const link = parseTexInclude(masked, name, commands.lastIndex);
      if (!link) continue;
      const path = link.target ?? block(match.index);
      const resolved = texIncludeName(path);
      if (!/\.(?:tex|ltx)$/i.test(resolved) || resolved.split('/').some(p => !p || p.startsWith('.'))) block(match.index);
      const base = link.relative ? prefix : '';
      const child = dir + base + resolved;
      const childBase = base + (/^subfile(?:include)?$/.test(name)
        ? path.slice(0, path.lastIndexOf('/') + 1) : link.dir || '');
      if (files.has(child)) throw new RenameBlocked('ambiguous').at(file, match.index);
      if (files.size >= 160) throw new RenameBlocked('limit');
      files.set(child, childBase);
    }
    // An exact old key passed to a command we cannot interpret may be
    // another label consumer (including a package-defined wrapper).
    // A subfile by itself cannot establish the set of referrers.
    if (filePath === root && !main) throw new RenameBlocked('root');
    for (const opt of masked.matchAll(/(?:\[|,)\s*label\s*=\s*\{?([^,}\]\s]+)/g)) {
      if (opt[1] === oldKey) block(opt.index!);
      if (isValidLabelKey(opt[1])) keys.add(opt[1]);
    }
    const args = /\\([a-zA-Z@]+)\*?\s*[\[{]\s*([\p{L}\p{M}\p{N}_:+.()/=-]+)\s*[\]},]|\\[^\r\n]/gu;
    while ((match = args.exec(masked))) {
      if (match[2] !== oldKey) continue;
      const from = match.index + match[0].lastIndexOf(oldKey);
      if (!known.has(from) && !/^(?:cite|input|include|begin|end|section|chapter|title|caption|bibitem)$/.test(match[1])) block(from);
    }
    let line = 1, start = 0, next = text.indexOf('\n');
    for (const span of spans) {
      keys.add(span.key);
      if (keys.size > 100_000) throw new RenameBlocked('limit');
      if (span.key !== oldKey) continue;
      if (++count > 50_000) throw new RenameBlocked('limit');
      if (/^label\*?$/.test(span.cmd) && ++definitions > 1) throw new RenameBlocked('ambiguous').at(file, span.from);
      while (next >= 0 && next < span.from) { line++; start = next + 1; next = text.indexOf('\n', start); }
      file.spans.push({ from: span.from, to: span.to, cmd: span.cmd, line, column: span.from - start + 1 });
    }
    if (file.spans.length) targets.push(file);
  }
  if (definitions !== 1) throw new RenameBlocked('ambiguous');
  return { targets, count, keys };
}
