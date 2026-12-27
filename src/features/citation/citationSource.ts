import { tr, type Lang, type MessageKey } from '../../ui/i18n';
import { detached, group, maskTex, spaces, type Group } from '../paperMap/texScan';

const classic = { cite: 'citation.standard', nocite: 'citation.unprinted' } as const;
const names = { citeauthor: 'citation.author', citeyear: 'citation.year' } as const;
const nat = {
  citep: 'citation.parenthetical', citet: 'citation.narrative', ...classic,
  citealp: 'citation.bare', citealt: 'citation.bareText', ...names, citeyearpar: 'citation.yearpar',
} as const;
const bib = {
  parencite: 'citation.parenthetical', textcite: 'citation.narrative', ...classic,
  autocite: 'citation.automatic', footcite: 'citation.footnote', ...names, citetitle: 'citation.title',
} as const;
const known: Record<string, MessageKey> = { ...nat, ...bib };
const isCommand = (value: string) =>
  /^(?:[Cc]ite(?:p|t|alp|alt|author|year|yearpar|title|date|url|num)?|[Pp]arencite|[Tt]extcite|[Aa]utocite|[Ff]oot(?:full)?cite|[Ss]martcite|[Ff]ullcite|[Ss]upercite|nocite)\*?$/.test(value);
const isMulti = /^(?:[Cc]ites|(?:[Pp]aren|[Tt]ext|[Aa]uto|[Ff]oot|[Ss]mart|[Ss]uper|[Ff]ull)cites)\*?$/;
const isVolume = /^(?:[Vv]|(?:[PpTtAaFfSs]|[Ff]t)v)olcites?\*?$/;
export const citationWithoutPages = (command: string) => /^(?:nocite|supercite|cite(?:author|year|yearpar|num|url))\*?$/i.test(command);

function commands(source: string, current?: string): Record<string, MessageKey> {
  const head = source.split(/\\begin\s*\{document\}/, 1)[0];
  const packages = /\\\\|\\(?:usepackage|RequirePackage)\b/g;
  let biblatex = false, natbib = false;
  for (const match of head.matchAll(packages)) {
    if (match[0] === '\\\\') continue;
    const at = match.index! + match[0].length;
    const names = group(head, group(head, at, '[')?.end ?? at)?.text.split(',').map(s => s.trim());
    if (names?.includes('biblatex')) biblatex = true;
    if (names?.includes('natbib')) natbib = true;
  }
  const stem = current?.toLowerCase().replace(/\*$/, '');
  if (stem && Object.hasOwn(bib, stem) && !Object.hasOwn(nat, stem)) return bib;
  if (stem && Object.hasOwn(nat, stem) && !Object.hasOwn(bib, stem)) return nat;
  return biblatex ? bib : natbib ? nat : classic;
}

export interface CitationForm { value: string; label: string }

export function citationForms(tex: string, lang: Lang, current?: string): CitationForm[] {
  if (current && (current.endsWith('*') || isMulti.test(current) || isVolume.test(current))) {
    return [{ value: current, label: '\\' + current }];
  }
  // Constrain package inspection to a bounded header. An existing command is
  // evidence of its family even in an included chapter without a preamble.
  const source = maskTex(tex.slice(0, 256_000));
  const result = Object.entries(commands(source, current)).filter(([value]) => !current || value !== 'nocite' || value === current)
    .map(([value, key]) => ({ value, label: tr(lang, key) }));
  if (current && isCommand(current) && !result.some(f => f.value === current)) {
    result.unshift({ value: current, label: '\\' + current });
  }
  return result;
}

export function validCitationKey(key: string) {
  // REVTeX / achemso use leading stars and bracketed fragments as syntax.
  return key.length > 0 && key.length <= 512 && !key.startsWith('*') && !/[\s\\{}[\]%#,$&^~\x00-\x1f\x7f]/.test(key);
}

function validKeys(keys: readonly string[]): boolean {
  return keys.length > 0 && keys.length <= 128 && keys.every(validCitationKey) && new Set(keys).size === keys.length;
}

function noteSource(note: string): string | null {
  if (note.length > 512 || /[\\{}[\]%#$&^_\x00-\x1f\x7f]/.test(note)) return null;
  return note.trim().replace(/–/g, '--').replace(/\u00a0/g, '~').replace(/\b(pp?\.|ch\.)\s+(?=\d)/gi, '$1~');
}

export function buildCitation(keys: readonly string[], command: string, pages = ''): string | null {
  const page = noteSource(pages);
  if (page === null || page && citationWithoutPages(command) || !Object.hasOwn(known, command) || !validKeys(keys)) return null;
  return '\\' + command + (page ? '[' + page + ']' : '') + '{' + keys.join(',') + '}';
}

export interface Citation {
  from: number;
  to: number;
  source: string;
  command: string;
  keys: string[];
  pages: string;
  prenote: string;
  noteReadOnly: boolean;
  preReadOnly: boolean;
  body: Group;
  notes: Group[];
  pre?: Group;
  post?: Group;
  volume?: Group;
  index: number;
  count: number;
}

function literalArgument(source: string, pos: number) {
  const commands = /\\\\|\\(string|meaning|noexpand|endinput|end|detokenize|path|url|nolinkurl|href|texttt|verb|label|ref|includegraphics|index)(?![A-Za-z@])/g;
  let match;
  while ((match = commands.exec(source)) && match.index < pos) {
    const cmd = match[1];
    if (!cmd) continue;
    const at = commands.lastIndex;
    if (cmd === 'endinput') return true;
    if (cmd === 'string' || cmd === 'meaning' || cmd === 'noexpand') {
      if (spaces(source, at) === pos) return true;
      continue;
    }
    const option = spaces(source, at);
    const options = group(source, at, '[', source.length);
    if (source[option] === '[' && (!options || options.end > pos)) return true;
    const start = spaces(source, options?.end ?? at);
    if (start >= pos || source[start] !== '{') continue;
    const arg = group(source, start, '{', source.length);
    if (!arg || arg.end > pos || cmd === 'end' && arg.text.trim() === 'document') return true;
    commands.lastIndex = arg.end;
  }
  return false;
}

interface Part { body: Group; pre?: Group; post?: Group; volume?: Group; keys: string[] }
const displayNote = (arg?: Group) => (arg?.text ?? '').replace(/~/g, ' ').replace(/--/g, '–');

// Each group keeps its own note(s), optional volume and key list. The leading
// (multiprenote)(multipostnote) pair and every other group are opaque on write.
function readCommand(s: string, command: string, from: number): Part[] | null {
  let at = from + 1 + command.length;
  const volumeCommand = isVolume.test(command), multi = isMulti.test(command) || volumeCommand && /s\*?$/.test(command);
  if (multi) {
    for (let i = 0; i < 2; i++) {
      const prefix = group(s, at, '(', 1024);
      if (!prefix) break;
      at = prefix.end;
    }
  }
  const parts: Part[] = [];
  do {
    if (parts.length >= 64 || at - from > 8192) return null;
    const first = group(s, at, '[', 1024);
    if (first) at = first.end;
    const volume = volumeCommand ? group(s, at, '{', 1024) : undefined;
    if (volumeCommand && !volume) return null;
    if (volume) at = volume.end;
    const second = group(s, at, '[', 1024);
    if (second) at = second.end;
    const body = group(s, at);
    if (!body || body.end - from > 8192 || command === 'nocite' && first) return null;
    const keys = body.text.split(',', 129).map(key => detached(key.trim()));
    if (!validKeys(keys)) return null;
    parts.push({ body, keys, volume, pre: volume || second ? first : undefined, post: volume ? second : second ?? first });
    at = body.end;
  } while (multi && /[\[{]/.test(s[spaces(s, at)] ?? ''));
  return parts;
}

// Keep the single-command API conservative. The bubble opts into compound
// syntax only where a specific segment under the cursor can be targeted.
export function citationAt(tex: string, pos: number): Citation | null {
  return citationTargetAt(tex, pos, false);
}

export function citationTargetAt(tex: string, pos: number, compound = true): Citation | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= tex.length || tex.length > 16_000_000) return null;
  const visible = maskTex(tex);
  const re = /\\\\|\\([a-zA-Z@]+\*?)/g;
  let offset = Math.max(0, pos - 8192);
  while (offset && visible[offset - 1] === '\\') offset--;
  re.lastIndex = offset;
  let match;
  while ((match = re.exec(visible)) && match.index <= pos) {
    const command = match[1];
    if (!command || !(isCommand(command) || compound && (isMulti.test(command) || isVolume.test(command)))) continue;
    const from = match.index, parts = readCommand(visible, command, from);
    if (!parts) continue;
    const index = parts.findIndex(part => pos < part.body.end);
    if (index < 0) continue;
    const to = parts.at(-1)!.body.end;
    const source = tex.slice(from, to);
    if (source !== visible.slice(from, to) || /\r?\n[ \t]*\r?\n/.test(source) || literalArgument(visible, from)) return null;
    const part = parts[index], { body, pre, post, volume } = part;
    // The bubble must not keep another flattened manuscript alive via slices.
    for (const value of [body, pre, post, volume]) if (value) value.text = detached(value.text);
    return {
      from, to, command: detached(command), source: detached(source), ...part, index, count: parts.length,
      notes: [pre, post].filter((v): v is Group => !!v),
      pages: displayNote(post), prenote: displayNote(pre),
      noteReadOnly: !post && citationWithoutPages(command) || noteSource(post?.text ?? '') === null,
      preReadOnly: !pre || noteSource(pre.text) === null,
    };
  }
  return null;
}

function updateKeys(body: string, oldKeys: readonly string[], keys: readonly string[]) {
  const pieces = body.split(',');
  const before = pieces[0].match(/^\s*/)?.[0] ?? '';
  const after = pieces.at(-1)!.match(/\s*$/)?.[0] ?? '';
  const separators = pieces.slice(1).map((piece, i) =>
    (pieces[i].match(/\s*$/)?.[0] ?? '') + ',' + (piece.match(/^\s*/)?.[0] ?? ''));
  const oldIndex = new Map(oldKeys.map((key, i) => [key, i]));
  let next = before;
  for (let i = 0; i < keys.length; i++) {
    const previous = oldIndex.get(keys[i]) ?? 0;
    if (i) next += separators[previous - 1] ?? separators[0] ?? ',';
    next += keys[i];
  }
  return next + after;
}

// Work backwards within the original command. No formatter sees the outer
// notes, whitespace, any volume argument, or the other citations in a multicite.
export function rewriteCitation(original: Citation, keys: readonly string[], command: string, pages: string,
    prenote = original.prenote): string | null {
  const { source, from, body, pre, post, index } = original;
  const changeForm = command !== original.command;
  if (!validKeys(keys) || changeForm && (!Object.hasOwn(known, command) || !isCommand(original.command) ||
      original.command.endsWith('*') || command === 'nocite' ||
      citationWithoutPages(command) && (!!pre || !!pages))) return null;
  let out = source;
  const splice = (a: number, b: number, text: string) => {
    out = out.slice(0, a - from) + text + out.slice(b - from);
  };
  if (keys.join(',') !== original.keys.join(',')) {
    splice(body.start + 1, body.end - 1, updateKeys(body.text, original.keys, keys));
  }
  if (pages !== original.pages) {
    const value = noteSource(pages);
    if (value === null || original.noteReadOnly) return null;
    if (post) {
      // For [pre][post] the empty second argument preserves the first one's role.
      if (!value && (!pre || original.volume)) splice(post.start, post.end, '');
      else splice(post.start + 1, post.end - 1, value);
    } else if (value) splice(body.start, body.start, '[' + value + ']');
  }
  if (prenote !== original.prenote) {
    const value = noteSource(prenote);
    if (value === null || original.preReadOnly || !pre) return null;
    splice(pre.start + 1, pre.end - 1, value);
  }
  if (changeForm) splice(from + 1, from + 1 + original.command.length, command);
  if (out === source) return source;
  const check = readCommand(out, command, 0);
  if (!check || check.length !== original.count || check.at(-1)!.body.end !== out.length ||
      check[index]?.keys.join(',') !== keys.join(',') || check[index].volume?.text !== original.volume?.text) return null;
  return out;
}
