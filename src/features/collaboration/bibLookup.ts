import { bridge } from '../../bridge/nativeBridge';
import { scanEntry } from './bibEntry';

export type ParsedBibIdentifier =
  | { kind: 'arxiv'; id: string; baseId: string; version?: string; url: string }
  | { kind: 'doi'; doi: string; url: string };

export interface ArxivEntryMeta {
  id: string;
  baseId: string;
  version?: string;
  title: string;
  authors: string[];
  year: string;
  primaryClass?: string;
  journalRef?: string;
  doi?: string;
  url: string;
}

export interface BibHttpResponse {
  ok?: boolean;
  status?: number;
  body?: string;
  error?: string;
}

export type BibHttpInvoker = (params: Record<string, unknown>) => Promise<BibHttpResponse>;

export interface BibLookupTransport {
  invokeBibHttp?: BibHttpInvoker;
  fetchText?: (url: string, accept?: string) => Promise<BibHttpResponse>;
}

export interface BibLookupResult {
  ok: boolean;
  source?: 'crossref' | 'doi' | 'arxiv';
  identifier?: ParsedBibIdentifier;
  key?: string;
  title?: string;
  authors?: string;
  year?: string;
  bibtex?: string;
  error?: string;
}

const LEGACY_ARXIV_ARCHIVES = new Set([
  'acc-phys', 'adap-org', 'alg-geom', 'ao-sci', 'astro-ph', 'atom-ph', 'bayes-an',
  'chao-dyn', 'chem-ph', 'cmp-lg', 'comp-gas', 'cond-mat', 'cs', 'dg-ga', 'econ',
  'eess', 'funct-an', 'gr-qc', 'hep-ex', 'hep-lat', 'hep-ph', 'hep-th', 'math',
  'math-ph', 'mtrl-th', 'nlin', 'nucl-ex', 'nucl-th', 'patt-sol', 'physics',
  'plasm-ph', 'q-alg', 'q-bio', 'q-fin', 'quant-ph', 'solv-int', 'stat', 'supr-con',
]);

const TITLE_STOP_WORDS = new Set([
  'a', 'an', 'the', 'on', 'of', 'in', 'for', 'to', 'with', 'and', 'or', 'by',
  'from', 'at', 'as', 'is', 'are', 'via', 'toward', 'towards', 'using', 'into',
]);

function stripWrapperChars(raw: string): string {
  let s = (raw || '').trim();
  if ((s.startsWith('<') && s.endsWith('>')) || (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function cleanTrailingDoiPunct(raw: string): string {
  let s = raw.trim();
  while (/[.,;]$/.test(s)) s = s.slice(0, -1);
  while (s.endsWith(')')) {
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes > opens) s = s.slice(0, -1);
    else break;
  }
  while (s.endsWith(']')) {
    const opens = (s.match(/\[/g) || []).length;
    const closes = (s.match(/\]/g) || []).length;
    if (closes > opens) s = s.slice(0, -1);
    else break;
  }
  return s;
}

export function parseIdentifier(input: string): ParsedBibIdentifier | null {
  const s = stripWrapperChars(input);
  if (!s || s.length > 2048 || /\s{2,}|[\r\n\0]/.test(s)) return null;

  // 1. Explicit arXiv URL or arXiv: prefix (modern or legacy)
  const arxivPrefixed = /^(?:(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\/|arxiv\s*:\s*)(.+)$/i.exec(s);
  if (arxivPrefixed) {
    const body = arxivPrefixed[1]
      .replace(/[?#].*$/, '')
      .replace(/\.pdf$/i, '')
      .replace(/\/+$/, '')
      .trim();
    const mod = /^((?:0[7-9]|[1-9]\d)(?:0[1-9]|1[0-2])\.\d{4,5})(v\d+)?$/i.exec(body);
    if (mod) {
      const baseId = mod[1];
      const version = mod[2]?.toLowerCase();
      const id = version ? `${baseId}${version}` : baseId;
      return { kind: 'arxiv', id, baseId, version, url: `https://arxiv.org/abs/${baseId}` };
    }
    const leg = /^([a-z-]+(?:\.[A-Za-z-]+)?\/\d{7})(v\d+)?$/i.exec(body);
    if (leg) {
      const baseId = leg[1];
      const version = leg[2]?.toLowerCase();
      const id = version ? `${baseId}${version}` : baseId;
      return { kind: 'arxiv', id, baseId, version, url: `https://arxiv.org/abs/${baseId}` };
    }
    return null;
  }

  // 2. Explicit DOI URL or doi: prefix
  const doiPrefixed = /^(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi\s*:\s*)(10\.\d{4,9}\/[^\s"<>]+)$/i.exec(s);
  if (doiPrefixed) {
    const path = /^doi\s*:/i.test(s) ? doiPrefixed[1] : doiPrefixed[1].replace(/[?#].*$/, '');
    const doi = cleanTrailingDoiPunct(decodeSafe(path));
    if (/^10\.\d{4,9}\/[^\s<>"\x00-\x1f]+$/.test(doi)) return { kind: 'doi', doi, url: `https://doi.org/${doi}` };
  }

  // 3. Bare DOI (10.xxxx/...)
  const bareDoi = /^(10\.\d{4,9}\/[^\s"<>]+)$/.exec(s);
  if (bareDoi) {
    const doi = cleanTrailingDoiPunct(bareDoi[1]);
    if (/^10\.\d{4,9}\/[^\s<>"\x00-\x1f]+$/.test(doi)) return { kind: 'doi', doi, url: `https://doi.org/${doi}` };
  }

  // 4. Bare modern arXiv ID (YYMM.NNNN or YYMM.NNNNN with optional vN)
  const bareMod = /^((?:0[7-9]|[1-9]\d)(?:0[1-9]|1[0-2])\.\d{4,5})(v\d+)?$/i.exec(s);
  if (bareMod) {
    const baseId = bareMod[1];
    const version = bareMod[2]?.toLowerCase();
    const id = version ? `${baseId}${version}` : baseId;
    return { kind: 'arxiv', id, baseId, version, url: `https://arxiv.org/abs/${baseId}` };
  }

  // 5. Bare legacy arXiv ID (e.g. hep-th/9901001 or math.PR/0601234v2)
  const bareLeg = /^([a-z-]+(?:\.[A-Za-z-]+)?\/\d{7})(v\d+)?$/i.exec(s);
  if (bareLeg) {
    const archive = bareLeg[1].split(/[./]/, 1)[0].toLowerCase();
    if (LEGACY_ARXIV_ARCHIVES.has(archive)) {
      const baseId = bareLeg[1];
      const version = bareLeg[2]?.toLowerCase();
      const id = version ? `${baseId}${version}` : baseId;
      return { kind: 'arxiv', id, baseId, version, url: `https://arxiv.org/abs/${baseId}` };
    }
  }

  return null;
}

function decodeSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return fallback;
  }
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => safeFromCodePoint(parseInt(hex, 16), m))
    .replace(/&#(\d+);/g, (m, dec) => safeFromCodePoint(parseInt(dec, 10), m))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function collapseWs(s: string): string {
  return decodeXmlEntities(s).replace(/\s+/g, ' ').trim();
}

function asciiToken(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '');
}

function capFirst(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

function extractSurname(author: string): string {
  const clean = author.replace(/[{}]/g, '').trim();
  if (!clean) return '';
  if (clean.includes(',')) {
    return asciiToken(clean.split(',')[0]);
  }
  const parts = clean.split(/\s+/).filter(Boolean);
  return asciiToken(parts[parts.length - 1] || '');
}

export function generateDeterministicCiteKey(meta: {
  authors: string[];
  year: string;
  title: string;
  fallbackId?: string;
}): string {
  const surname = capFirst((extractSurname(meta.authors[0] || '') || '').toLowerCase());
  const yearMatch = /\d{4}/.exec(meta.year || '');
  const year = yearMatch ? yearMatch[0] : '';
  const rawWords = (meta.title || '')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .split(/[^A-Za-z0-9\u00C0-\u024F]+/)
    .map((w) => asciiToken(w))
    .filter((w) => w.length >= 2);
  const titleWord = rawWords.find((w) => !TITLE_STOP_WORDS.has(w.toLowerCase())) || rawWords[0] || '';
  const wordPart = capFirst(titleWord.toLowerCase());
  const combined = `${surname || 'Ref'}${year}${wordPart}`;
  if (combined && combined !== 'Ref') return combined;
  const fb = asciiToken(meta.fallbackId || '');
  return fb ? `arXiv${fb}` : 'RefEntry';
}

export function parseArxivAtomXml(xml: string, fallbackId = ''): ArxivEntryMeta | null {
  if (!xml || !xml.includes('<entry')) return null;
  const entryMatch = /<entry\b[^>]*>([\s\S]*?)<\/entry>/i.exec(xml);
  if (!entryMatch) return null;
  const entry = entryMatch[1];

  const readTag = (tag: string): string => {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = re.exec(entry);
    return m ? collapseWs(m[1]) : '';
  };

  const title = readTag('title');
  if (!title || /^error$/i.test(title)) return null;

  const rawIdUrl = readTag('id');
  const parsedFromUrl = parseIdentifier(rawIdUrl) || parseIdentifier(fallbackId);
  const baseId = parsedFromUrl?.kind === 'arxiv' ? parsedFromUrl.baseId : fallbackId.replace(/v\d+$/i, '');
  const version = parsedFromUrl?.kind === 'arxiv' ? parsedFromUrl.version : undefined;
  const id = parsedFromUrl?.kind === 'arxiv' ? parsedFromUrl.id : (fallbackId || baseId);
  if (!baseId) return null;

  const authors: string[] = [];
  const authorRe = /<author\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
  let am: RegExpExecArray | null;
  while ((am = authorRe.exec(entry)) !== null) {
    const name = collapseWs(am[1]);
    if (name) authors.push(name);
  }
  if (!authors.length) return null;

  const published = readTag('published') || readTag('updated');
  const yearMatch = /^(\d{4})/.exec(published);
  const year = yearMatch ? yearMatch[1] : '';

  const primaryCatMatch = /<arxiv:primary_category\b[^>]*\bterm="([^"]+)"/i.exec(entry)
    || /<category\b[^>]*\bterm="([^"]+)"/i.exec(entry);
  const primaryClass = primaryCatMatch ? decodeXmlEntities(primaryCatMatch[1]).trim() : undefined;

  const journalRef = readTag('arxiv:journal_ref') || undefined;
  const doi = readTag('arxiv:doi') || undefined;

  return {
    id,
    baseId,
    version,
    title,
    authors,
    year,
    primaryClass,
    journalRef,
    doi,
    url: `https://arxiv.org/abs/${baseId}`,
  };
}

function escapeBibFieldValue(val: string): string {
  const flat = val.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens: string[] = [];
  const openStack: number[] = [];
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i];
    if (ch === '\\' && i + 1 < flat.length) {
      tokens.push(ch + flat[i + 1]);
      i++;
      continue;
    }
    if (ch === '{') {
      openStack.push(tokens.length);
      tokens.push('{');
    } else if (ch === '}') {
      if (openStack.length > 0) {
        openStack.pop();
        tokens.push('}');
      } else {
        tokens.push('\\}');
      }
    } else {
      tokens.push(ch);
    }
  }
  for (const idx of openStack) tokens[idx] = '\\{';
  return tokens.join('');
}

export function formatArxivBibtex(meta: ArxivEntryMeta): { key: string; bibtex: string } {
  const key = generateDeterministicCiteKey({
    authors: meta.authors,
    year: meta.year,
    title: meta.title,
    fallbackId: meta.baseId,
  });
  const entryType = meta.journalRef ? 'article' : 'misc';
  const lines: string[] = [
    `@${entryType}{${key},`,
    `  title = {${escapeBibFieldValue(meta.title)}},`,
    `  author = {${escapeBibFieldValue(meta.authors.join(' and '))}},`,
  ];
  if (meta.year) lines.push(`  year = {${meta.year}},`);
  if (meta.journalRef) lines.push(`  journal = {${escapeBibFieldValue(meta.journalRef)}},`);
  lines.push(`  eprint = {${meta.baseId}},`);
  lines.push(`  archivePrefix = {arXiv},`);
  if (meta.primaryClass) lines.push(`  primaryClass = {${escapeBibFieldValue(meta.primaryClass)}},`);
  if (meta.doi) lines.push(`  doi = {${escapeBibFieldValue(meta.doi)}},`);
  lines.push(`  url = {${meta.url}}`);
  lines.push('}');
  return { key, bibtex: lines.join('\n') };
}

export function arxivAtomXmlToBibtex(
  xml: string,
  fallbackId = '',
): { meta: ArxivEntryMeta; key: string; bibtex: string } | null {
  const meta = parseArxivAtomXml(xml, fallbackId);
  if (!meta) return null;
  const { key, bibtex } = formatArxivBibtex(meta);
  return { meta, key, bibtex };
}

function readBibField(rawBib: string, fieldName: string): string {
  // Bounded display fallback for malformed quoted remote values only.
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*(?:\\{([^{}]*)\\}|"((?:\\\\.|[^"\\\\])*)"|([A-Za-z0-9_]+))`, 'i');
  const m = re.exec(rawBib);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/\s+/g, ' ').trim();
}

export function normalizeFetchedBibtex(rawBib: string): {
  bibtex: string;
  key: string;
  title: string;
  authors: string;
  year: string;
} | null {
  if (!rawBib || rawBib.length > 1_000_000) return null;
  const trimmed = rawBib.trim();
  const head = /^@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/.exec(trimmed);
  if (!head) return null;
  let depth = 0;
  let inQuotes = false;
  let end = -1;
  const startBrace = trimmed.indexOf('{');
  for (let i = startBrace; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      i++;
      continue;
    }
    if (ch === '"' && depth === 1) {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
  }
  if (end < 0 || end !== trimmed.length) return null;
  let block = trimmed.slice(0, end).trim();
  // Format compact single-line CrossRef transform responses onto clean readable lines
  if (!block.includes('\n')) {
    let out = '';
    let braceDepth = 0;
    let inQuotes = false;
    for (let i = 0; i < block.length; i++) {
      const ch = block[i];
      if (ch === '\\' && i + 1 < block.length) {
        out += ch + block[i + 1];
        i++;
        continue;
      }
      if (ch === '"' && braceDepth <= 1) inQuotes = !inQuotes;
      if (!inQuotes) {
        if (ch === '{') {
          braceDepth++;
          out += ch;
          continue;
        }
        if (ch === '}') {
          braceDepth--;
          if (braceDepth === 0) {
            out = out.trimEnd() + '\n}';
            continue;
          }
          out += ch;
          continue;
        }
        if (ch === ',' && braceDepth === 1) {
          out += ',\n  ';
          while (i + 1 < block.length && /\s/.test(block[i + 1])) i++;
          continue;
        }
      }
      out += ch;
    }
    block = out.replace(/,\n\s+\n\}$/, '\n}');
  }
  // Parse nested fields once. Keep the loose quoted-text preview available
  // for malformed remote records; the write path requires a full scan.
  const parsed = scanEntry(block, 0);
  const field = (name: string) => parsed?.entry ? (parsed.entry.fields[name] || '').replace(/\s+/g, ' ').trim()
    : readBibField(block, name);
  return {
    bibtex: block,
    key: head[2].trim(),
    title: field('title'),
    authors: field('author'),
    year: field('year'),
  };
}

function doiResponse(raw: string, requested: string, allowAbsent = false) {
  const normalized = normalizeFetchedBibtex(raw);
  if (!normalized) return null;
  const entry = scanEntry(normalized.bibtex, 0)?.entry;
  if (!entry || entry.expressions?.has('doi')) return null;
  if (!entry.fields.doi && allowAbsent) return normalized;
  const actual = parseIdentifier((entry.fields.doi || '').replace(/\\([_&#%])/g, '$1'));
  return actual?.kind === 'doi' && actual.doi.toLowerCase() === requested.toLowerCase() ? normalized : null;
}

function defaultBibHttpInvoker(params: Record<string, unknown>): Promise<BibHttpResponse> {
  if (!bridge.isNative) {
    return Promise.resolve({ ok: false, error: 'Native bridge unavailable' });
  }
  return bridge.invoke<BibHttpResponse>('bib.http', params).catch((e: any) => ({
    ok: false,
    error: String(e?.message || e),
  }));
}

async function defaultFetchText(url: string, accept = '*/*'): Promise<BibHttpResponse> {
  if (typeof fetch !== 'function') return { ok: false, error: 'fetch unavailable' };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: { Accept: accept },
      signal: ctrl?.signal,
    });
    const body = await resp.text();
    return { ok: resp.ok, status: resp.status, body };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function lookupBibtexByIdentifier(
  input: string,
  transport: BibLookupTransport = {},
): Promise<BibLookupResult> {
  const parsed = parseIdentifier(input);
  if (!parsed) {
    return { ok: false, error: 'Unrecognized DOI or arXiv identifier' };
  }

  const invokeBibHttp = transport.invokeBibHttp ?? defaultBibHttpInvoker;
  const fetchText = transport.fetchText ?? defaultFetchText;

  if (parsed.kind === 'doi') {
    const encodedDoi = encodeURIComponent(parsed.doi);
    const crossrefPath = `/works/${encodedDoi}/transform/application/x-bibtex`;
    const crossrefRes = await invokeBibHttp({
      target: 'crossref',
      path: crossrefPath,
      method: 'GET',
      accept: 'application/x-bibtex',
      url: `https://api.crossref.org${crossrefPath}`,
      headers: { Accept: 'application/x-bibtex' },
    }).catch(() => ({ ok: false, body: '' } as BibHttpResponse));

    if (crossrefRes?.ok && crossrefRes.body) {
      const norm = doiResponse(crossrefRes.body, parsed.doi);
      if (norm) {
        return { ok: true, source: 'crossref', identifier: parsed, ...norm };
      }
    }

    const doiSegPath = `/${parsed.doi.split('/').map(encodeURIComponent).join('/')}`;
    const doiRes = await invokeBibHttp({
      target: 'doi',
      path: doiSegPath,
      method: 'GET',
      accept: 'application/x-bibtex',
      url: `https://doi.org${doiSegPath}`,
      headers: { Accept: 'application/x-bibtex' },
    }).catch(() => ({ ok: false, body: '' } as BibHttpResponse));

    if (doiRes?.ok && doiRes.body) {
      const norm = doiResponse(doiRes.body, parsed.doi);
      if (norm) {
        return { ok: true, source: 'doi', identifier: parsed, ...norm };
      }
    }

    return {
      ok: false,
      identifier: parsed,
      error: doiRes?.error || crossrefRes?.error || 'DOI lookup failed',
    };
  }

  // arXiv lookup: 1) native bib.http (arxiv Atom XML) -> 2) fetch Atom XML -> 3) DataCite arXiv DOI via bib.http
  const arxivPath = `/api/query?id_list=${encodeURIComponent(parsed.id)}`;
  const arxivUrl = `https://export.arxiv.org${arxivPath}`;

  const nativeArxiv = await invokeBibHttp({
    target: 'arxiv',
    path: arxivPath,
    method: 'GET',
    accept: 'application/atom+xml',
    url: arxivUrl,
    headers: { Accept: 'application/atom+xml' },
  }).catch(() => ({ ok: false, body: '' } as BibHttpResponse));

  if (nativeArxiv?.ok && nativeArxiv.body) {
    const conv = arxivAtomXmlToBibtex(nativeArxiv.body);
    if (conv && conv.meta.baseId.toLowerCase() === parsed.baseId.toLowerCase() && (!parsed.version || conv.meta.version === parsed.version)) {
      return {
        ok: true,
        source: 'arxiv',
        identifier: parsed,
        key: conv.key,
        title: conv.meta.title,
        authors: conv.meta.authors.join(' and '),
        year: conv.meta.year,
        bibtex: conv.bibtex,
      };
    }
  }

  const fetchArxiv = await fetchText(arxivUrl, 'application/atom+xml').catch(() => ({ ok: false, body: '' } as BibHttpResponse));
  if (fetchArxiv?.ok && fetchArxiv.body) {
    const conv = arxivAtomXmlToBibtex(fetchArxiv.body);
    if (conv && conv.meta.baseId.toLowerCase() === parsed.baseId.toLowerCase() && (!parsed.version || conv.meta.version === parsed.version)) {
      return {
        ok: true,
        source: 'arxiv',
        identifier: parsed,
        key: conv.key,
        title: conv.meta.title,
        authors: conv.meta.authors.join(' and '),
        year: conv.meta.year,
        bibtex: conv.bibtex,
      };
    }
  }

  // Fallback for Windows native host where bib.http allowlist permits doi.org: official arXiv DataCite DOI
  const arxivDoiPath = `/10.48550/arXiv.${parsed.baseId.split('/').map(encodeURIComponent).join('/')}`;
  const doiFallback = await invokeBibHttp({
    target: 'doi',
    path: arxivDoiPath,
    method: 'GET',
    accept: 'application/x-bibtex',
    url: `https://doi.org${arxivDoiPath}`,
    headers: { Accept: 'application/x-bibtex' },
  }).catch(() => ({ ok: false, body: '' } as BibHttpResponse));

  if (doiFallback?.ok && doiFallback.body) {
    const norm = doiResponse(doiFallback.body, '10.48550/arXiv.' + parsed.baseId, true);
    if (norm) {
      return { ok: true, source: 'arxiv', identifier: parsed, ...norm };
    }
  }

  return {
    ok: false,
    identifier: parsed,
    error: nativeArxiv?.error || fetchArxiv?.error || doiFallback?.error || 'arXiv lookup failed',
  };
}
