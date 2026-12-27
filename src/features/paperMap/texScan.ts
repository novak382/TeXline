import type { PaperKind, ProjectCoverage, ProjectIssue, ProjectScope } from './types';

// These environments carry the content of a float. Outside a float they
// represent an object of their own, but never a second copy of the same float.
export const tableBody = /^(?:tabular[xy]?|xltabular|longtable|longtabu|tabu|(?:long|tall)?tblr|(?:mp)?supertabular|(?:mp)?xtabular|threeparttable|ThreePartTable|NiceTabular[XW]?)$/;
export const figureBody = /^(?:tikzpicture|circuitikz|tikzcd|pspicture|picture|forest|asy|gnuplottex|pgfpicture|mfpic|schemestart)$/;
export const algorithmBody = /^(?:algorithmicx?|pseudocode|algpseudocode)$/;
export const codeBody = /^(?:lstlisting|minted|verbatim|[BL]?Verbatim|code|pycode|alltt|tcblisting|lstlistingx|Highlighting|sourcecode|Sinput|Soutput)$/;
export const environments: [RegExp, PaperKind][] = [
  [/^(?:figure|figurehere|wrapfigure|sidewaysfigure|subfigure|marginfigure|SCfigure|figwindow|scheme|subscheme|wrapscheme|sidewaysscheme|plate|teaserfigure)$/, 'figure'],
  [figureBody, 'figure'],
  [/^(?:table|tablehere|wraptable|sidewaystable|subtable|SCtable|margintable|tablewindow|deluxetable|splitdeluxetable|rotatetable|ctable)$/, 'table'],
  [tableBody, 'table'],
  [/^(?:algorithm|algorithm2e|algorithme|procedure|function)$/, 'algorithm'],
  [algorithmBody, 'algorithm'],
  [/^listing$/, 'code'],
  [codeBody, 'code'],
  [/^(?:equation|subequations|align|flalign|alignat|xalignat|xxalignat|gather|multline|eqnarray|displaymath|reaction|reactions|chemequation)$/, 'equation'],
  [/^(?:theorem|thm|lemma|lem|proposition|prop|corollary|cor|definition|defn?|remark|rem|example|ex|assumption|claim|conjecture|hypothesis|hyp|axiom|result|observation|fact|problem|question|case)$/i, 'theorem'],
  [/^(?:proof|proofsketch|Proof)$/, 'proof'],
  [/^(?:quote|quotation|verse|(?:foreign|hyphen)?displayc?quote|blockquote|epigraph|poem)$/, 'quote'],
  [/^(?:abstract|frame)$/, 'section'],
];
export const refCommand = /^(?:ref|eqref|pageref|autoref|Autoref|autopageref|nameref|Nameref|[cC](?:page)?ref|[vV](?:page)?ref|labelc(?:page)?ref|(?:lc)?name[cC]ref|subref|fullref|[cCvV](?:page)?refrange|hyperref|prettyref|fref|Fref)$/;
export const citeCommand = /^(?:cite(?:t|p|alt|alp|author|year|yearpar|title|url|num|date|field|authornum|online)?|bibentry|[rtpsf]cite|(?:paren|text|auto|foot|footfull|smart|super|full|no|block|head|side|short|long|page|year|online|bare|inline)cite|cites|(?:paren|text|auto|foot|smart|super|full)cites|(?:[pfsat]|ft)?volcites?)$/i;

// Lexical helpers for TeX and BibTeX. No expansion, I/O or persistent caches.
export interface Group { text: string; start: number; end: number }

// WebView2/V8 implements slices as views onto the source string. Flatten a
// bounded excerpt into its own backing store before exposing it to the UI.
export function detached(value: string): string {
  return value.length < 13 ? value : (' ' + value).slice(1);
}

export function spaces(s: string, at: number): number {
  while (at < s.length && /\s/.test(s[at])) at++;
  return at;
}

// Balanced arguments. Inside [...] a ] shielded by {...} is part of the value.
// Bound recovery time on half-written headings.
export function group(s: string, at: number, open = '{', max = 8192, comments = false): Group | undefined {
  const start = spaces(s, at);
  if (s[start] !== open) return;
  const stop = Math.min(s.length, start + max);
  let braces = 0, brackets = 0;
  for (let i = start + 1; i < stop; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (comments && c === '%') {
      const newline = s.indexOf('\n', i + 1);
      if (newline < 0 || newline >= stop) return;
      i = newline;
    }
    else if (c === '{') {
      if (++braces > 64) return;
    }
    else if (c === '}' && (braces > 0 || open === '{')) {
      if (braces-- === 0) return { text: s.slice(start + 1, i), start, end: i + 1 };
    } else if (open !== '{' && !braces) {
      if (c === open) {
        if (++brackets > 64) return;
      }
      else if (c === (open === '[' ? ']' : open === '<' ? '>' : ')') && brackets-- === 0) {
        return { text: s.slice(start + 1, i), start, end: i + 1 };
      }
    }
  }
}

export function skipOptions(s: string, at: number, open = '['): number {
  for (let i = 0; i < 3; i++) {
    const value = group(s, at, open);
    if (!value) break;
    at = value.end;
  }
  return at;
}

// Commas and field-like text inside braced captions or styles are literal.
// Discard a malformed field rather than treating its content as a new key.
export function* options(s: string): Generator<[string, string]> {
  let start = 0;
  for (let i = 0; i <= s.length; ++i) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{' || c === '[') {
      const part = group(s, i, c);
      if (!part) return;
      i = part.end - 1;
      continue;
    }
    if (c !== ',' && i < s.length) continue;
    const field = s.slice(start, i).trim();
    start = i + 1;
    const eq = field.indexOf('=');
    if (eq < 1) continue;
    const name = field.slice(0, eq).trim(), value = field.slice(eq + 1).trim();
    const arg = group(value, 0);
    yield [name, arg?.end === value.length ? arg.text : value];
  }
}

export function plain(s: string, max = 180): string {
  const value = s.slice(0, 8192)
    .replace(/\\(?:label|index|footnote|thanks|[a-zA-Z]*cite[a-z]*|begin|end)\*?(?:\s*\[[^\]]{0,128}\]){0,2}\s*\{[^{}]*\}/g, ' ')
    .replace(/\\texorpdfstring\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$2')
    .replace(/\\(?:emph|enquote|text(?:it|bf|rm|sc|sf|normal|tt|sl|superscript|subscript)?|mathrm|mathbf|mathit|mathcal|protect|noindent|small|large|bfseries|itshape|centering|maketitle|nonumber|notag|mkbibemph|mkbibquote|mkbibitalic|ce|ch)\b/g, '')
    .replace(/\\[a-zA-Z]*ref\*?\s*\{([^{}]+)\}/g, '$1')
    .replace(/\\(LaTeX|TeX)\b/g, '$1')
    .replace(/\\([%$#&_])/g, '$1').replace(/\\\\|[~\s]+/g, ' ').replace(/[{}$]/g, '').trim();
  if (value.length <= max) return detached(value);
  const cut = max - 1;
  return detached(value.slice(0, cut - Number(/[\uD800-\uDBFF]/.test(value[cut - 1]))).trimEnd() + '…');
}

// Stream forward; retain the preceding break for inclusive end lines just
// before a new command, e.g. adjacent \bibitem entries.
export function lineReader(s: string): (offset: number) => number {
  let line = 1, previous = -1, next = s.indexOf('\n');
  return offset => {
    while (next >= 0 && next < offset) { line++; previous = next; next = s.indexOf('\n', next + 1); }
    return line - Number(previous === offset);
  };
}

export function literalPath(value: string): string | undefined {
  let path = value.trim().replace(/^"([^"]+)"$/, '$1');
  if (path.startsWith('{') && path.endsWith('}')) path = path.slice(1, -1);
  path = path.replace(/^(?:\.\/)+/, '');
  if (!path || path.length > 512 || /[\\:{}?%$~#*<>|\x00-\x1f"]/.test(path) ||
      path.replace(/\/$/, '').split('/').some(part => !part || /[. ]$/.test(part) ||
        /^(?:con|prn|nul|aux|lpt\d|com\d)(?:\.|$)/i.test(part))) return;
  return detached(path);
}

// Both the loader and the graph use these same literal, project-relative
// resources. Consume escaped backslashes and stop at the effective file end.
export function* bibliographyNames(source: string): Generator<string> {
  for (const entry of bibliographySources(source)) yield entry.name;
}

// Keep resource-list separators outside arguments. A biblatex resource is
// one filename, whereas refsection and legacy bibliography take lists.
function bibRequest(source: string, command: string, at: number) {
  const section = command === 'begin' || command.endsWith('refsection');
  if (command === 'begin') {
    const env = group(source, at);
    if (env?.text.trim() !== 'refsection') return;
    at = env.end;
  }
  if (section && source[spaces(source, at)] !== '[') return;
  const arg = section ? group(source, at, '[') : group(source, skipOptions(source, at));
  const names: string[] = [];
  if (!arg) return { names, dynamic: true, end: at };
  let dynamic = false;
  function add(value: string) {
    const path = literalPath(value);
    // An extensionless refsection item may be a label assigned elsewhere.
    if (!path || path.endsWith('/') || section && !/\.bib$/i.test(path)) dynamic = true;
    else names.push(/\.bib$/i.test(path) ? path : path + '.bib');
  }
  if (!section && command !== 'bibliography') add(arg.text);
  else {
    let start = 0;
    for (let i = 0; i <= arg.text.length; i++) {
      const c = arg.text[i];
      if (c === '\\') { i++; continue; }
      if (c === '{' || c === '[') {
        const sub = group(arg.text, i, c);
        if (!sub) { dynamic = true; break; }
        i = sub.end - 1;
      } else if (c === ',' || i === arg.text.length) {
        add(arg.text.slice(start, i));
        start = i + 1;
      }
    }
  }
  return { names, dynamic, end: arg.end };
}

export function* bibliographySources(source: string): Generator<{ name: string; command: string; line: number }> {
  if (!source.includes('bibliography') && !source.includes('bibresource') && !source.includes('refsection')) return;
  const lineAt = lineReader(source);
  const commands = /\\\\|\\(bibliography|add(?:global|section)?bibresource|(?:new)?refsection|begin|endinput|end)(?![a-zA-Z@])/g;
  let match;
  while ((match = commands.exec(source))) {
    if (!match[1]) continue;
    if (match[1] === 'endinput') return;
    if (match[1] === 'end') {
      if (group(source, commands.lastIndex)?.text.trim() === 'document') return;
      continue;
    }
    const request = bibRequest(source, match[1], commands.lastIndex);
    if (!request) continue;
    for (const name of request.names) yield { name, command: match[1], line: lineAt(match.index) };
    commands.lastIndex = request.end;
  }
}

const literalEnv = /^(?:verbatim|[BL]?Verbatim|VerbatimOut|lstlisting|minted|comment|filecontents|code|pycode|luacode|asy|gnuplottex|tcblisting|lstlistingx|Highlighting|sourcecode|Sinput|Soutput)\*?$/;
export const macroDeclarationHint = /\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|def)\b/;
const declaration = /^(?:[a-z]*newcommand|providecommand|DeclareRobustCommand|[a-z]*newenvironment|(?:New|Renew|Provide|Declare)Document(?:Command|Environment)|[egx]?def)$/;

function declarationEnd(s: string, at: number, cmd: string): number {
  function trivia(offset: number) {
    let i = spaces(s, offset);
    while (s[i] === '%') {
      const end = s.indexOf('\n', i + 1);
      if (end < 0) return s.length;
      i = spaces(s, end + 1);
    }
    return i;
  }
  at = trivia(at);
  const name = group(s, at, '{', 8192, true);
  at = name?.end ?? at;
  if (!name) {
    at = spaces(s, at);
    if (s[at++] !== '\\') return at - 1;
    while (at < s.length && /[a-zA-Z@]/.test(s[at])) at++;
  }
  if (cmd.endsWith('def')) {
    while (at < s.length && !/[{\\]/.test(s[at])) {
      at = s[at] === '%' ? trivia(at) : at + 1;
    }
  } else {
    at = trivia(at);
    for (let i = 0; i < 3 && s[at] === '['; i++) {
      at = trivia(group(s, at, '[', 8192, true)?.end ?? s.length);
    }
    if (cmd.includes('Document')) at = trivia(group(s, at, '{', 8192, true)?.end ?? at);
  }
  // An incomplete declaration must not release its body as executable input.
  if (s[at] === '{') at = group(s, at, '{', s.length, true)?.end ?? s.length;
  if (/environment$/i.test(cmd)) {
    at = trivia(at);
    if (s[at] === '{') at = group(s, at, '{', s.length, true)?.end ?? s.length;
  }
  return at;
}

// Replace non-executable text without changing source offsets. Preserve listing
// delimiters/options for labels and captions; never inspect code as LaTeX.
export function maskTex(s: string, onDeclaration?: (start: number, end: number) => void): string {
  const re = /\\([a-zA-Z@]+)\*?|\\[^\n]|%/g;
  let result = '', cursor = 0, disabled = 0, disabledAt = 0, invertedAt = -1;
  const conditions: boolean[] = [];
  function hide(start: number, end: number) {
    if (end <= start) return;
    result += s.slice(cursor, start) + s.slice(start, end).replace(/[^\r\n]+/g, part => ' '.repeat(part.length));
    cursor = end;
  }
  let m;
  while ((m = re.exec(s))) {
    const cmd = m[1];
    const at = re.lastIndex;
    if (m[0] === '%') {
      const lineEnd = s.indexOf('\n', at);
      re.lastIndex = lineEnd < 0 ? s.length : lineEnd;
      if (!disabled) hide(m.index, re.lastIndex);
    } else if (!cmd) continue;
    else if (cmd === 'fi' && conditions.length) {
      const known = conditions.pop();
      if (disabled > conditions.length) { disabled = 0; hide(disabledAt, at); }
      else if (!disabled && known) hide(m.index, at);
    } else if (cmd === 'else' && conditions.length && conditions.at(-1)) {
      if (!disabled) { disabled = conditions.length; disabledAt = m.index; }
      else if (disabled === conditions.length) { disabled = 0; hide(disabledAt, at); }
    } else if (cmd.startsWith('if') && cmd !== 'ifthenelse' && conditions.length < 128) {
      const known = cmd === 'iffalse' || cmd === 'iftrue';
      conditions.push(known);
      if (known && !disabled) {
        if ((cmd === 'iftrue') !== (m.index === invertedAt)) hide(m.index, at);
        else { disabled = conditions.length; disabledAt = m.index; }
      }
    } else if (disabled) {
      continue;
    } else if (cmd === 'unless') {
      invertedAt = spaces(s, at);
      while (s[invertedAt] === '%') {
        const end = s.indexOf('\n', invertedAt);
        if (end < 0) break;
        invertedAt = spaces(s, end + 1);
      }
      hide(m.index, at);
    } else if (cmd === 'string' || cmd === 'newif') {
      const start = spaces(s, at);
      let end = start + 1;
      if (s[start] === '\\') {
        if (/[a-zA-Z@]/.test(s.charAt(end))) {
          while (end < s.length && /[a-zA-Z@]/.test(s[end])) end++;
        } else end++;
      }
      re.lastIndex = Math.min(s.length, end);
      hide(m.index, re.lastIndex);
    } else if (declaration.test(cmd)) {
      re.lastIndex = declarationEnd(s, at, cmd);
      onDeclaration?.(m.index, re.lastIndex);
      hide(m.index, re.lastIndex);
    } else if (/^(?:verb|Verb|lstinline|mintinline|url|path|nolinkurl|detokenize)$/.test(cmd)) {
      let start = cmd === 'verb' ? at : spaces(s, skipOptions(s, at));
      if (cmd === 'mintinline') start = spaces(s, group(s, start)?.end ?? start);
      const delimiter = s[start];
      if (!delimiter || delimiter === '\n' ||
          delimiter !== '{' && /^(?:url|path|nolinkurl|detokenize)$/.test(cmd)) continue;
      if (delimiter === '{' && cmd !== 'verb') re.lastIndex = group(s, start, '{', s.length, cmd === 'detokenize')?.end ?? s.length;
      else {
        let end = start + 1;
        while (end < s.length && s[end] !== '\n' && s[end] !== delimiter) end++;
        re.lastIndex = end + Number(s[end] === delimiter);
      }
      hide(m.index, re.lastIndex);
    } else if (cmd === 'begin') {
      const env = group(s, at, '{', 256);
      if (!env || !literalEnv.test(env.text)) continue;
      const closing = '\\end{' + env.text + '}';
      const start = /^(?:lstlisting|minted|[BL]?Verbatim)\*?$/.test(env.text)
        ? skipOptions(s, env.end) : env.end;
      const end = s.indexOf(closing, start);
      hide(start, end < 0 ? s.length : end);
      re.lastIndex = end < 0 ? s.length : end + closing.length;
    }
  }
  if (disabled) hide(disabledAt, s.length);
  return cursor ? result + s.slice(cursor) : s;
}

// All include consumers share the argument grammar. Editing tools must still
// supply their own (declaration-preserving) mask and reject unresolved targets.
export interface TexInclude {
  target?: string;
  dir?: string;
  relative: boolean;
  includeOnly: boolean;
  end: number;
}

export function texIncludeName(target: string): string {
  return /\.(?:tex|ltx|latex|sty|cls|def|tikz|pgf|bbl|txt)$/i.test(target) ? target : target + '.tex';
}

const pairCommand = /^(?:sub)?(?:import|inputfrom|includefrom)$/;
const singleCommand = /^(?:input|include|subfile|subfileinclude)$/;
const dependencyHint = /\\(?:input|include(?:only)?|subfile(?:include)?|(?:sub)?(?:import|inputfrom|includefrom)|bibliography|add(?:global|section)?bibresource|(?:new)?refsection|begin(?=\s*\{\s*refsection\s*\})|InputIfFileExists)(?![a-zA-Z@])/;

export function parseTexInclude(s: string, command: string, at: number): TexInclude | undefined {
  const pair = pairCommand.test(command);
  if (!pair && !singleCommand.test(command)) return;
  const result: TexInclude = {
    relative: !pair || command.startsWith('sub'),
    includeOnly: command.includes('include'), end: at,
  };
  at = spaces(s, at);
  if (pair && s[at] === '*') at = spaces(s, at + 1);
  let arg = group(s, at), value = arg?.text;
  if (pair) {
    if (!arg) return result;
    const folder = arg.text.trim();
    const dir = /^(?:\.\/)*\.?$/.test(folder) ? '' : literalPath(folder);
    arg = group(s, arg.end);
    if (!arg || dir === undefined) return result;
    result.dir = dir ? dir.replace(/\/?$/, '/') : '';
    value = arg.text;
  } else if (!arg && command === 'input') {
    const bare = /^(?:"[^"\r\n\\]+"|[^\s\\{}"%]+)/.exec(s.slice(at, at + 515));
    if (!bare) return result;
    value = bare[0];
    const stop = at + value.length;
    if (stop < s.length && !/[\s}%]/.test(s[stop]) && !/^\\(?:relax|fi|else)(?![a-zA-Z@])/.test(s.slice(stop, stop + 12))) return result;
    result.end = stop;
  }
  if (arg) result.end = arg.end;
  const name = value && literalPath(value);
  if (!name || name.endsWith('/')) return result;
  result.target = (result.dir || '') + name;
  return result;
}

export interface ProjectRequest extends TexInclude {
  kind: 'include';
  command: string;
  start: number;
  line: number;
  conditional?: boolean;
  filter?: string[];
  problem?: ProjectIssue['reason'];
}

/** A lexical read index. Never execute a macro, guess a path from an argument
 * fragment or let a command in a verbatim example initiate I/O. */
export function projectSource(raw: string): { masked: string; requests: ProjectRequest[] } {
  const requests: ProjectRequest[] = [];
  let declaration = -1;
  const masked = maskTex(raw, (start, end) => {
    if (declaration < 0 && dependencyHint.test(raw.slice(start, end))) declaration = start;
  });
  if (declaration < 0 && !dependencyHint.test(masked)) {
    return { masked, requests };
  }
  const lineAt = lineReader(masked);
  const tokens = /\\([a-zA-Z@]+)(\*)?|\\[^\n]|[{}]/g;
  const conditions: boolean[] = [];
  let match, uncertain = 0, depth = 0, pendingHeading = -1;
  const issue = (start: number, command: string, problem: ProjectIssue['reason']) => {
    requests.push({ kind: 'include', command, start, line: lineAt(start), relative: false, includeOnly: false, end: start, problem });
  };
  while ((match = tokens.exec(masked))) {
    const cmd = match[1], start = match.index, at = tokens.lastIndex;
    if (!cmd) {
      if (match[0] === '{') depth++;
      else if (match[0] === '}' && depth) depth--;
      continue;
    }
    if (requests.length >= 1024) { issue(start, cmd, 'budget'); break; }
    if (/^(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)$/.test(cmd)) {
      // Recover after a partially typed heading, but never exit a balanced
      // enclosing argument on seeing an example of a section command.
      if (depth === 1 && pendingHeading >= 0 && masked[start - 1] === '\n' &&
          !group(masked, pendingHeading)) {
        issue(start, cmd, 'dynamic');
        depth = 0;
      }
      if (!depth) pendingHeading = skipOptions(masked, at);
    }
    if (cmd === 'endinput' || cmd === 'end' && group(masked, at)?.text.trim() === 'document') {
      if (uncertain || depth) issue(start, cmd, 'conditional');
      break;
    }
    if (cmd === 'InputIfFileExists') { issue(start, cmd, 'conditional'); continue; }
    if (cmd === 'fi') {
      if (conditions.pop()) uncertain--;
      continue;
    }
    if (cmd.startsWith('if') && cmd !== 'ifthenelse') {
      if (conditions.length >= 128) { issue(start, cmd, 'budget'); break; }
      const dynamic = cmd !== 'iftrue' && cmd !== 'iffalse';
      conditions.push(dynamic);
      if (dynamic) uncertain++;
      continue;
    }
    if (cmd === 'includeonly') {
      const arg = group(masked, at);
      const values = arg?.text.trim() === '' ? [] : arg?.text.split(',').map(literalPath);
      if (depth || uncertain || !values || values.some(v => !v || v.endsWith('/'))) {
        issue(start, cmd, uncertain ? 'conditional' : 'dynamic');
      } else {
        requests.push({ kind: 'include', start, command: cmd, line: lineAt(start), relative: false, includeOnly: false,
          end: arg!.end, filter: (values as string[]).map(texIncludeName) });
      }
      if (arg) tokens.lastIndex = arg.end;
      continue;
    }
    if (/^(?:bibliography|add(?:global|section)?bibresource|(?:new)?refsection|begin)$/.test(cmd)) {
      const request = bibRequest(masked, cmd, at);
      if (!request) continue;
      if (uncertain || request.dynamic) issue(start, cmd === 'begin' ? 'refsection' : cmd, uncertain ? 'conditional' : 'dynamic');
      tokens.lastIndex = request.end;
      continue;
    }
    const parsed = parseTexInclude(masked, cmd, at);
    if (!parsed) continue;
    // Unknown command arguments can contain examples, delayed execution or
    // alternative branches. Do not probe a file merely because it was named.
    if (depth) {
      issue(start, cmd, 'dynamic');
      tokens.lastIndex = parsed.end;
      continue;
    }
    requests.push({ kind: 'include', command: cmd, start, line: lineAt(start), conditional: !!uncertain, ...parsed });
    tokens.lastIndex = parsed.end;
  }
  if (declaration >= 0 && declaration < (match?.index ?? raw.length)) {
    requests.push({ kind: 'include', command: 'macro', start: declaration, line: lineReader(raw)(declaration),
      relative: false, includeOnly: false, end: declaration, problem: 'dynamic' });
  }
  return { masked, requests };
}

export function projectChild(request: ProjectRequest, prefix: string, filter?: ReadonlySet<string>) {
  if (!request.target) return;
  // import.sty changes the search path to its directory argument, even if
  // the second argument has an additional directory of its own.
  const base = request.relative ? prefix : '';
  const suffix = base + texIncludeName(request.target);
  if (suffix.length > 4096) return;
  const nested = request.dir !== undefined ? base + request.dir :
    request.command.startsWith('subfile') ? suffix.slice(0, suffix.lastIndexOf('/') + 1) : base;
  // import.sty passes its resolved path to \include, including for
  // \subfileinclude. Plain \include tests the author's own argument.
  const entry = request.command === 'include' ? texIncludeName(request.target) : suffix;
  return { suffix, prefix: nested, excluded: !!filter && request.includeOnly && !filter.has(entry) };
}

export function projectCoverage(scope: ProjectScope = 'project'): ProjectCoverage {
  return { scope, complete: true, files: [], activeFiles: [], excludedFiles: [], conditionalFiles: [], issues: [], omittedIssues: 0 };
}

// A second expansion repeats every descendant, including labels in nested
// inputs. Record a depth-first interval per file, not a second subtree.
export class SourceOccurrences {
  private order: string[] = [];
  private spans = new Map<string, { start: number; end?: number }>();
  readonly repeated = new Set<string>();

  enter(key: string): void {
    this.spans.set(key, { start: this.order.length });
    this.order.push(key);
  }
  leave(key: string): void {
    this.spans.get(key)!.end = this.order.length;
  }
  revisit(key: string): 'cycle' | 'repeated' | undefined {
    const range = this.spans.get(key);
    if (!range) return;
    if (range.end === undefined) return 'cycle';
    if (!this.repeated.has(key)) {
      for (let i = range.start; i < range.end; i++) this.repeated.add(this.order[i]);
    }
    return 'repeated';
  }
}

export function recordIssue(report: ProjectCoverage, issue: ProjectIssue): void {
  report.complete = false;
  const entries = report.issues;
  if (entries.length < 64) { entries.push(issue); return; }
  report.omittedIssues++;
  // A long list of unread files must not hide a later budget exhaustion,
  // cycle or other distinct failure mode from the caller.
  if (entries.some(old => old.reason === issue.reason)) return;
  const known = new Set<ProjectIssue['reason']>();
  let duplicate = -1;
  for (let i = 0; i < entries.length; i++) {
    if (known.has(entries[i].reason)) duplicate = i;
    else known.add(entries[i].reason);
  }
  if (duplicate >= 0) entries[duplicate] = issue;
}

// A hint only. The caller must authorize and verify the candidate before use.
// Never resolve a relative hint via the process current working directory.
export function magicRootPath(filePath: string, source: string, ambiguous?: () => void): string | undefined {
  if (!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(filePath)) return;
  const base = filePath.replace(/\\/g, '/').split('/');
  base.pop();
  let candidate: string | undefined;
  for (const line of source.slice(0, 8192).split(/\r?\n/, 32)) {
    if (!/^\s*(?:%|$)/.test(line)) break;
    const hint = /^\s*%\s*!\s*tex\s+root\s*=\s*(.*?)\s*$/i.exec(line);
    if (!hint) continue;
    const name = hint[1].replace(/^"([^"]+)"$/, '$1').replace(/\\/g, '/');
    if (name.startsWith('/') || !/\.(?:tex|ltx|latex)$/i.test(name)) return;
    const parts = base.slice();
    for (const part of name.split('/')) {
      if (part === '.') continue;
      if (part === '..') {
        if (parts.length <= 1) return;
        parts.pop();
      } else if (literalPath(part) === part) parts.push(part);
      else return;
    }
    const path = parts.join(filePath.includes('\\') ? '\\' : '/');
    if (candidate && path !== candidate) { ambiguous?.(); return; }
    candidate = path;
  }
  return candidate;
}
