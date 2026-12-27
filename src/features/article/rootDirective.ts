import { literalPath } from '../paperMap/texScan';

// Only edit the filename in a leading magic comment. A directive embedded in
// examples or ordinary body text is never a root declaration.
export function rootDirective(header: string, rel: string) {
  if (literalPath(rel) !== rel || !/\.(?:tex|ltx|latex)$/i.test(rel)) return;
  let edit: { from: number; to: number; text: string } | undefined;
  let at = 0, line = 0;
  for (const row of header.split('\n')) {
    if (!/^\s*(?:%|$)/.test(row)) break;
    if (at + row.length > 8192 || ++line > 32) return;
    const match = /^([ \t]*%[ \t]*![ \t]*tex[ \t]+root[ \t]*=[ \t]*)(.*?)([ \t\r]*)$/i.exec(row);
    if (match) {
      if (edit) return;
      const quoted = /^"[^"]+"$/.test(match[2]);
      if (!literalPath(match[2]) && !/^(?:\.\.\/)+[^%{}"#\\]+$/.test(match[2])) return;
      const from = at + match[1].length;
      edit = { from, to: from + match[2].length, text: quoted ? '"' + rel + '"' : rel };
    }
    at += row.length + 1;
  }
  return edit ?? { from: 0, to: 0, text: '% !TeX root = ' + rel + '\n' };
}
