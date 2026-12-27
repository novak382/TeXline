export interface BibEntry {
  type: string;
  key: string;
  startOffset: number;
  endOffset: number;
  raw: string;
  fields: Record<string, string>;
  expressions?: Set<string>;
}

export interface Span { from: number; to: number; kind: string }
const special = /^(?:comment|string|preamble)$/;
export const validKey = /^[^\s,{}()\\%#"'=\u0000-\u001f]+$/u;

function skip(s: string, i: number): number {
  while (i < s.length) {
    if (/\s/.test(s[i])) i++;
    else if (s[i] === '%') {
      const n = s.indexOf('\n', i);
      if (n < 0) return s.length;
      i = n + 1;
    } else break;
  }
  return i;
}

export function closed(s: string, i: number): number {
  const quoted = s[i] === '"';
  let depth = quoted ? 0 : 1;
  for (++i; i < s.length; ++i) {
    const c = s[i];
    if (c === '\\') { ++i; continue; }
    if (c === '{') depth++;
    if (c === '}' && --depth < 0) return -1;
    if (!depth && c === (quoted ? '"' : '}')) return i + 1;
  }
  return -1;
}

// Only literal values can be edited. Keep macros and concatenations intact.
export function scanEntry(s: string, start: number, spans?: Map<string, Span>) {
  const head = /@([a-z]+)\s*([({])/iy;
  head.lastIndex = start;
  const m = head.exec(s);
  if (!m) return;
  const type = m[1].toLowerCase(), end = m[2] === '{' ? '}' : ')';
  let at = skip(s, head.lastIndex);
  if (special.test(type)) {
    let d = 0;
    for (; at < s.length; at++) {
      if (s[at] === '\\') { at++; continue; }
      if (type !== 'comment' && !d && s[at] === '"') {
        const to = closed(s, at);
        if (to < 0) return;
        at = to - 1;
        continue;
      }
      if (s[at] === end && !d) return { next: at + 1 };
      if (s[at] === '{' || type === 'comment' && end === ')' && s[at] === '(') d++;
      if (s[at] === '}' || type === 'comment' && end === ')' && s[at] === ')') d--;
      if (d < 0) return;
    }
    return;
  }
  const keyAt = at, comma = s.indexOf(',', at);
  if (comma < at) return;
  const key = s.slice(at, comma).trim();
  if (!validKey.test(key)) return;
  at = skip(s, comma + 1);
  const fields: Record<string, string> = Object.create(null);
  let expressions: Set<string> | undefined;
  let appendAt = comma + 1, needsComma = false;
  const field = /([\w.:-]+)\s*=\s*/y, bare = /[^\s,"{}%#()=]+/y;
  while (at < s.length && s[at] !== end) {
    field.lastIndex = at;
    const match = field.exec(s);
    if (!match) return;
    const name = match[1].toLowerCase();
    if (Object.hasOwn(fields, name)) return;
    at = skip(s, field.lastIndex);
    const from = at;
    let to = at, kind = s[at];
    for (;;) {
      if (s[at] === '{' || s[at] === '"') to = closed(s, at);
      else {
        bare.lastIndex = at;
        if (!bare.exec(s)) return;
        to = bare.lastIndex;
      }
      if (to <= at) return;
      at = skip(s, to);
      if (s[at] !== '#') break;
      kind = '#';
      at = skip(s, at + 1);
    }
    if (kind !== '"' && kind !== '{') kind = /^\d+$/.test(s.slice(from, to)) ? 'number' : 'macro';
    if (kind === 'macro') (expressions ??= new Set()).add(name);
    const inset = kind === '"' || kind === '{' ? 1 : 0;
    fields[name] = s.slice(from + inset, to - inset).trim();
    spans?.set(name, { from, to, kind });
    if (s[at] === ',') { appendAt = at + 1; needsComma = false; at = skip(s, at + 1); }
    else if (s[at] === end) { appendAt = to; needsComma = true; }
    else return;
  }
  if (s[at] !== end) return;
  const next = at + 1;
  return { next, keyAt, appendAt, needsComma, entry: {
    type, key, startOffset: start, endOffset: next, raw: s.slice(start, next), fields, expressions,
  } };
}

/** Stream to read-only consumers without retaining the full entry index. */
export function visitBibliography(raw: string, visit: (entry: BibEntry) => void): boolean {
  const head = /%[^\n]*|@[a-z]+\s*[({]/ig;
  for (let m; (m = head.exec(raw));) {
    if (m[0][0] === '%') continue;
    const parsed = scanEntry(raw, m.index);
    if (!parsed) return false;
    if (parsed.entry) visit(parsed.entry);
    head.lastIndex = parsed.next;
  }
  return true;
}

export function scanBibliography(raw: string) {
  const entries: BibEntry[] = [];
  const complete = visitBibliography(raw, entry => entries.push(entry));
  return { entries, complete };
}

export function parseBibEntries(raw: string): BibEntry[] {
  return scanBibliography(raw).entries;
}

// Display only. Keep the exact TeX and its protected groups in entry.fields.
const accents: Record<string, string> = {
  "'": '\u0301', '\x60': '\u0300', '"': '\u0308', '^': '\u0302', '~': '\u0303', '=': '\u0304',
  '.': '\u0307', c: '\u0327', v: '\u030c', H: '\u030b', u: '\u0306', r: '\u030a', k: '\u0328',
};
export function displayBibText(text: string): string {
  return text.replace(/\\(['"\x60^~=.]|[cvHurk](?![A-Za-z]))\s*\{?(\\[ij]|[A-Za-z])\}?/g,
    (_, mark: string, letter: string) => (letter.at(-1) + accents[mark]).normalize('NFC'))
    .replace(/\\([%&#_$])/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

/** BibTeX splits names on unprotected "and" only. Keep a group or a compound
 * family name together instead of guessing from the last word. */
export function bibFamilies(text: string, limit = 3): string[] {
  const names: string[] = [];
  let start = 0, comma = -1, depth = 0, surname = 0, particle = /^\p{Ll}/u.test(text) ? 0 : -1;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    if (c === '}') depth--;
    if (depth) continue;
    if (c === ',' && comma < 0) comma = i;
    const split = i === text.length || (/\s/.test(c) && /^and\s/i.test(text.slice(i + 1, i + 5)));
    if (!split) {
      if (/\s|~/.test(c) && comma < 0 && i + 1 < text.length && !/[\s~]/.test(text[i + 1])) {
        surname = i + 1;
        if (particle < 0 && /\p{Ll}/u.test(text[i + 1])) particle = surname;
      }
      continue;
    }
    const family = comma >= 0 ? text.slice(start, comma) : text.slice(particle >= 0 ? particle : surname, i);
    const name = displayBibText(family);
    if (name) names.push(name);
    if (names.length >= limit) break;
    i += 4;
    while (i + 1 < text.length && /\s/.test(text[i + 1])) i++;
    start = surname = i + 1;
    particle = /\p{Ll}/u.test(text[start] ?? '') ? start : -1;
    comma = -1;
  }
  return names;
}
