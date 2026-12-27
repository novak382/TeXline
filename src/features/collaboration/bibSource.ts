import { parseIdentifier } from './bibLookup';

import { scanBibliography, scanEntry, closed, visitBibliography, type Span, type BibEntry } from './bibEntry';
export { type BibEntry, validKey, scanEntry, scanBibliography, parseBibEntries } from './bibEntry';

const fieldName = /^[A-Za-z][\w.:-]*$/;

export function patchBibEntryInSource(fullBib: string, entry: BibEntry, updated: Record<string, string>): string {
  const { startOffset, endOffset, raw, key } = entry;
  if (!Object.keys(updated).length || fullBib.slice(startOffset, endOffset) !== raw) return fullBib;
  // The old range can still compare equal inside a comment, or after a
  // duplicate was added elsewhere. Check its place in the whole bibliography.
  let matches = 0, located = false;
  const complete = visitBibliography(fullBib, candidate => {
    if (candidate.key.toLowerCase() !== key.toLowerCase()) return;
    matches++;
    if (candidate.startOffset === startOffset && candidate.endOffset === endOffset) located = true;
  });
  if (!complete || !located || matches !== 1) return fullBib;
  const spans = new Map<string, Span>();
  const parsed = scanEntry(raw, 0, spans);
  if (!parsed?.entry || parsed.entry.key !== key || parsed.next !== raw.length) return fullBib;
  const edits: { from: number; to: number; text: string }[] = [];
  const added: string[] = [];
  for (const [name, val] of Object.entries(updated)) {
    if (!fieldName.test(name) || name !== name.toLowerCase() || val.includes('\0')) return fullBib;
    if (val === (parsed.entry.fields[name] || '')) continue;
    const braced = '{' + val + '}';
    if (closed(braced, 0) !== braced.length) return fullBib;
    const span = spans.get(name);
    if (!span) {
      if (val.trim()) added.push(name + ' = ' + braced);
      continue;
    }
    if (span.kind === 'macro') return fullBib;
    const prior = raw.slice(span.from + 1, span.to - 1);
    const value = span.kind === 'number' || !prior.trim() ? val :
      prior.slice(0, prior.length - prior.trimStart().length) + val + prior.slice(prior.trimEnd().length);
    const quoted = '"' + value + '"';
    const text = span.kind === 'number' && /^\d+$/.test(val) ? val :
      span.kind === '"' && closed(quoted, 0) === quoted.length ? quoted : '{' + value + '}';
    edits.push({ from: span.from, to: span.to, text });
  }
  if (added.length) {
    const eol = fullBib.includes('\r\n') ? '\r\n' : '\n';
    const prefix = eol + (/[\r\n]([ \t]*)[\w.:-]+\s*=/.exec(raw)?.[1] ?? '  ');
    const at = raw.trimEnd().length - 1;
    const from = raw.slice(0, at).trimEnd().length;
    if (parsed.needsComma) edits.push({ from: parsed.appendAt, to: parsed.appendAt, text: ',' });
    edits.push({ from, to: from, text: prefix + added.join(',' + prefix) + (parsed.needsComma ? '' : ',') });
  }
  if (!edits.length) return fullBib;
  let out = raw;
  // Process equal offsets in reverse insertion order (a new field may follow the new comma).
  for (const edit of edits.reverse().sort((a, b) => b.from - a.from)) {
    out = out.slice(0, edit.from) + edit.text + out.slice(edit.to);
  }
  const check = scanEntry(out, 0);
  if (!check?.entry || check.next !== out.length || check.entry.key !== key) return fullBib;
  const expected = { ...parsed.entry.fields };
  for (const [name, value] of Object.entries(updated)) {
    if (spans.has(name) || value.trim()) expected[name] = value.trim();
  }
  if (Object.keys(check.entry.fields).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => check.entry!.fields[k] !== v)) return fullBib;
  return fullBib.slice(0, startOffset) + out + fullBib.slice(endOffset);
}

function normalizeIdentifier(value = ''): string {
  return value.trim().replace(/^\{([^{}]*)\}$/, '$1').replace(/\\([_&#%])/g, '$1');
}

function identity(value?: string) {
  const id = parseIdentifier(normalizeIdentifier(value));
  if (!id) return '';
  if (id.kind === 'arxiv') return '10.48550/arxiv.' + id.baseId.toLowerCase();
  const doi = id.doi.toLowerCase();
  if (!doi.startsWith('10.48550/arxiv.')) return doi;
  const record = parseIdentifier('arXiv:' + doi.slice('10.48550/arxiv.'.length));
  return record?.kind === 'arxiv' ? '10.48550/arxiv.' + record.baseId : doi;
}

export function validFieldValue(value: string) {
  const braced = '{' + value + '}';
  return !value.includes('\0') && closed(braced, 0) === braced.length;
}

function idCandidates(entry: BibEntry) {
  const { doi, eprint, url, archiveprefix, eprinttype, arxiv } = entry.fields;
  const allowEprint = [archiveprefix, eprinttype].every(v => !v || /^arxiv$/i.test(normalizeIdentifier(v)));
  return [doi, allowEprint ? eprint : '', arxiv, url].map(normalizeIdentifier).filter(Boolean);
}

export function identifiers(e: BibEntry) {
  return Array.from(new Set(idCandidates(e).map(identity).filter(Boolean)));
}

export function idForLookup(entry: BibEntry) {
  return idCandidates(entry).find(value => !!identity(value));
}

export function hasSameIdentity(a: BibEntry, b: BibEntry) {
  const left = identifiers(a), right = identifiers(b);
  const ld = identity(a.fields.doi), rd = identity(b.fields.doi);
  if (ld && rd && ld !== rd && !ld.startsWith('10.48550/arxiv.') && !rd.startsWith('10.48550/arxiv.')) return false;
  return left.some(v => right.includes(v));
}

function remoteText(value: string) {
  let math = false;
  const result = value.replace(/\\.|[$&#%_]/g, token => {
    if (token[0] === '\\') return token;
    if (token === '$') { math = !math; return token; }
    if (token === '_' && math) return token;
    return '\\' + token;
  });
  return math ? null : result;
}

// Escape raw prose returned by upstream services, never local or pasted
// source. Do not rewrite machine identifiers or already-escaped accents.
export function prepareFetchedRecord(raw: string): string | null {
  const source = raw.trim(), result = scanEntry(source, 0);
  if (!result?.entry || result.next !== source.length || !safeFetchedValue(source)) return null;
  const fields = result.entry.fields, changes: Record<string,string> = {};
  for (const name of ['author','editor','title','journal','journaltitle','booktitle','publisher']) {
    if (!fields[name]) continue;
    if (result.entry.expressions?.has(name)) return null;
    const clean = remoteText(fields[name]);
    if (clean === null) return null;
    if (clean !== fields[name]) changes[name] = clean;
  }
  if (!Object.keys(changes).length) return source;
  const patched = patchBibEntryInSource(source, result.entry, changes);
  return patched === source ? null : patched;
}

export function metadataProposal(current: BibEntry, fetched: string): Record<string, string> | null {
  const normalized = prepareFetchedRecord(fetched);
  if (!normalized) return null;
  const { entries, complete } = scanBibliography(normalized);
  if (!complete || entries.length !== 1 || !hasSameIdentity(current, entries[0])) return null;
  const before = new Map<string, Span>(), after = new Map<string, Span>();
  scanEntry(current.raw, 0, before);
  scanEntry(entries[0].raw, 0, after);
  const changes: Record<string, string> = {};
  for (const name of ['title', 'author', 'editor', 'journal', 'journaltitle', 'booktitle', 'publisher',
    'year', 'volume', 'number', 'pages', 'doi', 'url', 'isbn', 'issn']) {
    const value = entries[0].fields[name];
    if (!value || current.fields[name] === value || before.get(name)?.kind === 'macro' || after.get(name)?.kind === 'macro') continue;
    if (/[\r\n]/.test(current.fields[name] || '')) continue;
    // A service's flattened string cannot establish that a protected group,
    // TeX accent, suffix, consortium or non-Latin spelling is interchangeable.
    if ((name === 'author' || name === 'editor') && /[{}\\~]|[^\x20-\x7e]/.test(current.fields[name] || '')) continue;
    if (name === 'doi' && current.fields.doi) continue;
    if (name === 'year' && current.fields.date) continue;
    if (name === 'journal' && current.fields.journaltitle || name === 'journaltitle' && current.fields.journal) continue;
    if (!safeFetchedValue(value)) return null;
    changes[name] = value;
  }
  return changes;
}

// Remote records are data, never executable TeX supplied by the metadata service.
export function safeFetchedValue(s: string): boolean {
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\^\^|\\(?![&%#$_{}~,’'"\x60^=. !,:;/-]|(?:textit|textbf|textsc|texttt|textrm|emph|LaTeX|TeX|ss|o|O|ae|AE|aa|AA|oe|OE|c|u|v|H|i|j|b|d|r|t|k)(?![a-zA-Z@]))/.test(s);
}
