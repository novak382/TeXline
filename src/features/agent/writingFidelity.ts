import { citeCommand, group, refCommand, spaces } from '../paperMap/texScan';

// Conservative gate for automatic acceptance, not a TeX validator or sandbox.
// Uncertain fragments still go through the existing editable review.
function anchors(source: string): string[] | undefined {
  const keep: string[] = [];
  const stack: string[] = [];
  for (let i = 0; i < source.length;) {
    const start = i;
    const c = source[i++];
    if (c === '^' && source[i] === '^') return;
    if (c === '%') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end + 1;
      keep.push(source.slice(start, i));
    } else if (c === '{') stack.push('}');
    else if (c === '}') {
      if (stack.pop() !== '}') return;
    } else if (c === '$') {
      const delimiter = source[i] === '$' ? source.slice(start, ++i) : '$';
      if (stack.at(-1) === delimiter) stack.pop();
      else stack.push(delimiter);
    } else if (c === '\\') {
      if (i === source.length) return;
      while (i < source.length && /[a-zA-Z@]/.test(source[i])) i++;
      const cmd = source.slice(start + 1, i);
      if (!cmd) {
        const token = source[i++];
        if (token === '(' || token === '[') stack.push(token === '(' ? ')' : ']');
        if ((token === ')' || token === ']') && stack.pop() !== token) return;
        continue;
      }
      if (/^(?:input|include|includeonly|includegraphics|includepdf|import|subfile|usepackage|documentclass|openin|openout|read|write|closeout|immediate|special|catcode|csname|directlua|verb|lstinline|def|xdef|edef|gdef|let|newcommand|renewcommand|providecommand|newenvironment|bibliography|addbibresource)$/.test(cmd)) return;
      if (cmd === 'begin' || cmd === 'end') {
        const env = group(source, i);
        if (!env || !/^[\w*@-]+$/.test(env.text) || /^(?:verbatim|lstlisting|minted)/i.test(env.text)) return;
        if (cmd === 'begin') stack.push('env:' + env.text);
        else if (stack.pop() !== 'env:' + env.text) return;
        i = env.end;
        keep.push(source.slice(start, i));
      } else if (cmd === 'label' || cmd === 'bibitem' || cmd === 'tag' || refCommand.test(cmd) || citeCommand.test(cmd)) {
        // Avoid guessing where repeated or compound citation arguments end.
        if (/cites$|volcite|refrange$|^hyperref$/i.test(cmd)) return;
        if (source[i] === '*') i++;
        while (source[spaces(source, i)] === '[') {
          const option = group(source, i, '[');
          if (!option) return;
          i = option.end;
        }
        const key = group(source, i);
        if (!key) return;
        i = key.end;
        keep.push(source.slice(start, i));
      }
    }
  }
  return stack.length ? undefined : keep;
}

export function safeDirectEdit(before: string, after: string): boolean {
  if (!after.trim() || after.includes('\x60\x60\x60') || /[\0\uD800-\uDFFF]/u.test(after)) return false;
  const old = anchors(before);
  if (!old) return false;
  const next = anchors(after);
  return !!next && old.length === next.length && old.every((item, i) => next[i] === item);
}
