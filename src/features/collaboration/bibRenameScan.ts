import { group, spaces } from '../paperMap/texScan';

const literalEnv = /^(?:verbatim|[BL]?Verbatim|VerbatimOut|lstlisting|minted|comment|code|pycode|luacode|asy|gnuplottex|tcblisting|lstlistingx|Highlighting|sourcecode|Sinput|Soutput)\*?$/;
const escapedListing = /(?:escapeinside|escapechar|mathescape|texcl|texcomments)\b/i;
const branchMacros = /^if(?:thenelse|strequal|strempty|blank|defempty|defstring|boolexpr|boolexpe|bool|toggle|num(?:equal|greater|less|comp)|dimcomp|cs(?:def|undef|string|strequal|blank|empty|void)|def|undef|citation|cite(?:seen|ibid|idem|opcit|loccit)|entry(?:seen|inbib|category|keyword)|entrytype|fieldundef|fieldequalstr)$/;
const unknownLiteral = /^(?:DefineVerbatimEnvironment|RecustomVerbatimEnvironment|CustomVerbatimEnvironment|newminted|newmintinline|lstnewenvironment|lstMakeShortInline|MakeShortVerb|DefineShortVerb|newtcblisting|NewTCBListing|NewDocumentVerb)$/;

/**
 * A write scan cannot use the reader's maskTex: a command body may be the
 * *only* occurrence of a key. Preserve executable definitions, including
 * their defaults, and both branches of unknown conditionals. Exclude known
 * inactive examples and literal text. Never expand tokens to discover keys.
 */
export function maskRefactorTex(source: string, block: (offset: number) => never): string {
  const token = /\\([a-zA-Z@]+)|\\[^\r\n]|[%{}]/g;
  const conditions: { disabled: boolean; constant: boolean; otherwise: boolean }[] = [];
  const chunks: string[] = [];
  let cursor = 0, inactive = 0, depth = 0;
  function hide(start: number, end: number, literal = false) {
    if (chunks.length > 600_000) block(start);
    // A literal *inside* a key/path is not whitespace, even if it ends
    // before the closing brace. Keep a non-key sentinel to reject that use.
    chunks.push(source.slice(cursor, start), literal ? '#' : '',
      source.slice(start + Number(literal), end).replace(/[^\r\n]+/g, s => ' '.repeat(s.length)));
    cursor = end;
  }
  function required(start: number, open = '{') {
    return group(source, start, open, 65536) ?? block(start);
  }
  function optionEnd(start: number) {
    let at = spaces(source, start);
    if (source[at] === '[') {
      const opt = required(at, '[');
      if (escapedListing.test(opt.text) || /%|\\(?:detokenize|string|verb|Verb|lstinline|mintinline|url|path|if|begin)/.test(opt.text)) block(at);
      at = spaces(source, opt.end);
    }
    return at;
  }
  let m;
  while ((m = token.exec(source))) {
    const command = m[1], start = m.index;
    let at = token.lastIndex;
    if (m[0] === '%') {
      while (at < source.length && source[at] !== '\n' && source[at] !== '\r') at++;
      if (!inactive) hide(start, at);
      token.lastIndex = at;
      continue;
    }
    if (!command) {
      if (!inactive && m[0] === '{') depth++;
      if (!inactive && m[0] === '}' && --depth < 0) block(start);
      continue;
    }
    if (command === 'fi' && conditions.length) {
      const condition = conditions.pop()!;
      if (condition.disabled && --inactive === 0) hide(cursor, at);
      continue;
    }
    if (command === 'else' && conditions.length) {
      const condition = conditions.at(-1)!;
      if (condition.otherwise) block(start);
      condition.otherwise = true;
      if (condition.constant) {
        condition.disabled = !condition.disabled;
        if (condition.disabled) {
          if (inactive++ === 0) { chunks.push(source.slice(cursor, start)); cursor = start; }
        } else if (--inactive === 0) hide(cursor, at);
      }
      continue;
    }
    if (command === 'newif' || command === 'ifdefined') {
      // The following token is an operand, not a nested conditional.
      const operand = spaces(source, at);
      const control = /^\\[a-zA-Z@]+/.exec(source.slice(operand, operand + 256))?.[0];
      if (!control || (command === 'newif' && !control.startsWith('\\if'))) block(start);
      token.lastIndex = operand + control.length;
      if (!inactive) hide(operand, token.lastIndex, true);
    }
    if (command.startsWith('if') && !branchMacros.test(command)) {
      if (conditions.length >= 256) block(start);
      const disabled = command === 'iffalse';
      conditions.push({ disabled, constant: disabled || command === 'iftrue', otherwise: false });
      if (disabled && inactive++ === 0) { chunks.push(source.slice(cursor, start)); cursor = start; }
      continue;
    }
    if (inactive) continue;
    if (command === 'unless' || unknownLiteral.test(command)) block(start);
    if (command === 'endinput' || (command === 'end' && group(source, at)?.text.trim() === 'document')) {
      if (depth || conditions.length ||
          (command === 'endinput' && !/^[ \t]*(?:%|\r|\n|$)/.test(source.slice(at)))) block(start);
      hide(start, source.length);
      break;
    } else if (command === 'string') {
      at = spaces(source, at);
      if (at === source.length || source[at] === '%' || source[at] === '#') block(start);
      if (source[at] === '\\') {
        at++;
        if (/[a-zA-Z@]/.test(source[at] ?? '')) {
          while (at < source.length && /[a-zA-Z@]/.test(source[at])) at++;
        } else if (at < source.length) at++;
      } else at++;
      hide(start, token.lastIndex = at, true);
    } else if (/^(?:verb|Verb|lstinline|mintinline|url|path|nolinkurl|detokenize)$/.test(command)) {
      if (source[at] === '*') at++;
      if (command !== 'verb') at = optionEnd(at);
      if (command === 'mintinline') at = spaces(source, required(at).end);
      const delimiter = source[at];
      if (!delimiter || /[\r\n]/.test(delimiter)) block(start);
      if (delimiter === '{' && command !== 'verb') {
        const arg = required(at);
        if ((command === 'detokenize' && arg.text.includes('%')) || /#\d/.test(arg.text)) block(start);
        at = arg.end;
      } else {
        if (/^(?:url|path|nolinkurl|detokenize)$/.test(command)) block(start);
        at++;
        while (at < source.length && !/[\r\n]/.test(source[at]) && source[at] !== delimiter) at++;
        if (source[at++] !== delimiter) block(start);
      }
      hide(start, token.lastIndex = at, true);
    } else if (command === 'begin') {
      const env = group(source, at, '{', 256);
      if (!env || /[\\%#]/.test(env.text) || /^filecontents\*?$/.test(env.text)) block(start);
      if (!literalEnv.test(env.text)) continue;
      // Options may contain real citations in captions. Leave these visible
      // but never turn an escape-enabled listing into a silent partial scan.
      let body = env.end;
      if (/^(?:lstlisting|minted|[BL]?Verbatim)\*?$/.test(env.text)) {
        body = optionEnd(body);
        if (env.text.startsWith('minted')) body = required(body).end;
      }
      const closing = '\\end{' + env.text + '}';
      const stop = source.indexOf(closing, body);
      if (stop < 0) block(start);
      if (!/^(?:verbatim|[BL]?Verbatim|lstlisting|minted|comment)\*?$/.test(env.text) &&
          /\\[a-zA-Z@]*(?:cite|bib|input|include|import)/i.test(source.slice(body, stop))) block(start);
      if (stop > body && source.slice(body, stop).includes('\n') &&
          source.slice(source.lastIndexOf('\n', stop) + 1, stop).trim()) block(stop);
      hide(body, token.lastIndex = stop + closing.length, true);
    } else if (/^(?:lstset|setminted|setmintedinline)$/.test(command)) {
      if (escapedListing.test(required(optionEnd(at)).text)) block(start);
    }
  }
  if (inactive || conditions.length) block(cursor);
  const masked = cursor ? chunks.join('') + source.slice(cursor) : source;
  // TeX's ^^ notation can construct an active command before tokenization.
  const encoded = masked.indexOf('^^');
  if (encoded >= 0) block(encoded);
  return masked;
}
