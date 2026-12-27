import { group, literalPath, magicRootPath, parseTexInclude, spaces, texIncludeName } from '../paperMap/texScan';
import { scanEntry } from './bibEntry';
import { maskRefactorTex } from './bibRenameScan';

export type RenameFailure = 'invalid' | 'ambiguous' | 'changed' | 'unreadable' | 'complex' | 'duplicate' | 'limit' | 'root';
export class RenameBlocked extends Error {
  filePath?: string;
  line?: number;
  column?: number;
  constructor(readonly reason: RenameFailure) { super(reason); }

  at(file: ProjectText, offset: number) {
    this.filePath = file.filePath;
    let start = 0, line = 1;
    for (let i = 0; i < offset; i++) if (file.text[i] === '\n') { start = i + 1; line++; }
    this.line = line;
    this.column = offset - start + 1;
    return this;
  }
}

export interface RenameSpan {
  from: number;
  to: number;
  kind: 'definition' | 'citation' | 'link' | 'alias';
  line?: number;
  column?: number;
}

export interface ProjectText {
  filePath: string;
  text: string;
}

export interface RenameTarget extends ProjectText {
  spans: RenameSpan[];
}

export const allowedKey = (value: string) => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._:+/-]{0,191}$/u.test(value);
export const slashPath = (path: string) => path.replace(/\\/g, '/');
function relativeName(raw: string, ext: 'bib' | 'tex') {
  const name = literalPath(raw);
  if (!name || name.endsWith('/') || name.startsWith('/') ||
      name.split('/').some(seg => seg.startsWith('.'))) throw new RenameBlocked('complex');
  if (ext === 'bib') {
    if (/\.(?:tex|ltx)$/i.test(name)) throw new RenameBlocked('complex');
    return /\.bib$/i.test(name) ? name : name + '.bib';
  }
  const tex = texIncludeName(name);
  if (/\.bib$/i.test(name) || !/\.(?:tex|ltx)$/i.test(tex)) throw new RenameBlocked('complex');
  return tex;
}

function keys(value: string, offset: number, kind: RenameSpan['kind'],
              record: (name: string, span: RenameSpan) => void) {
  for (const part of value.split(',')) {
    const token = part.trim();
    if (!token || token.length > 512 || /[{}\s\\%#~]/u.test(token)) throw new RenameBlocked('complex');
    // A merged citation can carry per-key notes or a star prefix. Without
    // knowing the active package these could also belong to a literal key.
    if (token !== '*' && /[*\[\]]/.test(token)) throw new RenameBlocked('complex');
    const from = offset + part.length - part.trimStart().length;
    record(token, { from, to: from + token.length, kind });
    offset += part.length + 1;
  }
}

// Keep the writable signatures explicit. Extending Paper Map's read-only
// recognizer must never give a new command permission to rewrite a key.
const directCitation = /^(?:cite(?:t|p|alt|alp|author|year|yearpar|title|url|num|date|field|authornum|online|talias|palias|main|list|name|authorpar)?|bibentry|defcitealias|entrydata|entryset|[rtpsf]cite|(?:paren|text|auto|foot|footfull|smart|super|full|no|block|head|side|short|long|page|year|online|bare|inline|[pf]?note)cite)$/i;
const groupedCitation = /^(?:(?:paren|text|auto|foot|smart|super|full|[pf]?note)?cites|(?:[fpsta]|ft|pt)?volcites?)$/i;

function parseTex(file: ProjectText, include: (name: string, prefix: string) => void, bib: (name: string) => void,
                  record: (name: string, span: RenameSpan) => void, prefix: string, root = false,
                  resources?: { labelled: boolean; section: boolean }) {
  const s = maskRefactorTex(file.text, offset => { throw new RenameBlocked('complex').at(file, offset); });
  const commands = /\\([a-zA-Z@]+)\*?|\\[^\n]/g;
  let match;
  while ((match = commands.exec(s))) try {
    const cmd = match[1];
    if (!cmd) continue;
    let at = spaces(s, commands.lastIndex);
    const direct = directCitation.test(cmd);
    if (direct && s[at] === '{') {
      const part = group(s, at, '{', 65536);
      if (!part) throw new RenameBlocked('complex');
      keys(part.text, part.start + 1, 'citation', record);
      commands.lastIndex = part.end;
      continue;
    }
    if (cmd === 'endinput' || (cmd === 'end' && group(s, at)?.text.trim() === 'document')) throw new RenameBlocked('complex');
    const link = parseTexInclude(s, cmd, commands.lastIndex);
    const arg = (open = '{') => {
      const v = group(s, at, open, 65536);
      if (!v) throw new RenameBlocked('complex');
      at = spaces(s, v.end);
      return v;
    };
    const options = (open = '[') => {
      for (let i = 0; i < 3 && s[at] === open; i++) arg(open);
    };
    if (root && cmd === 'documentclass') {
      options();
      if (arg().text.trim() === 'subfiles') throw new RenameBlocked('root');
      continue;
    } else if (/^ifentry(?:seen|inbib|category|keyword)$/.test(cmd)) {
      // BibLaTeX predicates consume an entry key first. Later arguments may
      // contain executable citations, or a category with the same name.
      const part = arg();
      if (part.text.includes(',')) throw new RenameBlocked('complex');
      keys(part.text, part.start + 1, 'link', record);
      continue;
    } else if (cmd === 'refsection' || cmd === 'newrefsection' ||
               (cmd === 'begin' && group(s, at)?.text.trim() === 'refsection')) {
      if (cmd === 'begin') arg();
      if (s[at] !== '[') continue;
      const list = arg('[').text;
      if (!list.trim()) continue;
      // An option may name a resource label instead of a file. Never
      // follow guessed filenames or resolve aliases across chapters.
      if (resources) {
        resources.section = true;
        if (resources.labelled) throw new RenameBlocked('complex');
      }
      for (const raw of list.split(',')) {
        if (!/\.bib$/i.test(raw.trim())) throw new RenameBlocked('complex');
        bib(relativeName(raw, 'bib'));
      }
    } else if (/^(?:bibliography|add(?:global|section)?bibresource)$/.test(cmd)) {
      const start = at;
      options();
      if (resources && /(?:\blabel\b|\\|#)/.test(s.slice(start, at))) {
        resources.labelled = true;
        if (resources.section) throw new RenameBlocked('complex');
      }
      const resource = arg().text;
      for (const raw of cmd === 'bibliography' ? resource.split(',') : [resource]) bib(relativeName(raw, 'bib'));
    } else if (link) {
      // Rename the complete project, including physically linked chapters
      // omitted from this run by \includeonly.
      if (!link.target) throw new RenameBlocked('complex');
      const base = link.relative ? prefix : '';
      const childDir = /^subfile(?:include)?$/.test(cmd)
        ? link.target.slice(0, link.target.lastIndexOf('/') + 1) : link.dir || '';
      include(base + relativeName(link.target, 'tex'), base + childDir);
      at = link.end;
    } else if (/^(?:addtocategory|defbibentryset)$/.test(cmd)) {
      const name = arg();
      if (cmd === 'defbibentryset') keys(name.text, name.start + 1, 'definition', record);
      const part = arg();
      keys(part.text, part.start + 1, 'citation', record);
      continue;
    } else if (direct || cmd === 'bibitem' || groupedCitation.test(cmd)) {
      const multi = /cites$/i.test(cmd);
      if (s[at] === '*') at = spaces(s, at + 1);
      if (multi) options('(');
      do {
        if (s[at] === '<') {
          const end = s.indexOf('>', at + 1);
          if (end === -1 || end - at > 128) throw new RenameBlocked('complex');
          at = spaces(s, end + 1);
        }
        options();
        if (/volcites?$/i.test(cmd)) { arg(); options(); }
        const part = arg();
        keys(part.text, part.start + 1, cmd === 'bibitem' ? 'definition' : 'citation', record);
      } while (multi && (s[at] === '[' || s[at] === '{'));
      // Keep walking options so nested citations in a prenote are found too.
      continue;
    } else if (/^(?:inputiffileexists|InputIfFileExists|InputIfFileExistsWithOptions|importfile|inputmintedtex|catcode|csname|scantokens|directlua|Declare(?:Multi)?CiteCommand|DeclareAutoCiteCommand|DeclareBibliographyAlias)$/.test(cmd)) {
      throw new RenameBlocked('complex');
    } else if (/cite/i.test(cmd) && !/^(?:setcitestyle|citestyle|citereset|AtEveryCitekey|AtEveryCite|AtNextCite|AtNextCitekey|ifciteseen|ifciteibid|ifciteidem|ifciteopcit|ifciteloccit)$/.test(cmd) &&
               (s[at] === '{' || s[at] === '[' || s[at] === '(' || s[at] === '<')) {
      // No reliable argument schema. A key could be in ANY mandatory or
      // optional argument, potentially behind a wrapper or another macro.
      throw new RenameBlocked('complex');
    } else continue;
    commands.lastIndex = at;
  } catch (error) {
    if (error instanceof RenameBlocked) throw error.at(file, match.index);
    throw error;
  }
}

function inspectBibliography(file: ProjectText, record: (name: string, span: RenameSpan) => void) {
  const source = file.text;
  const head = /%[^\n]*|@[a-z][\w.:-]*\s*[({]/ig;
  const seen = new Set<string>();
  const fields = new Map<string, { from: number; to: number; kind: string }>();
  for (let m; (m = head.exec(source));) {
    if (m[0][0] === '%') continue;
    fields.clear();
    const parsed = scanEntry(source, m.index, fields);
    if (!parsed) throw new RenameBlocked('complex').at(file, m.index);
    head.lastIndex = parsed.next;
    // A .bib field may itself contain executable LaTeX. Do not pretend
    // a metadata parser can safely interpret these embedded commands.
    if (!/^@comment\b/i.test(m[0]) && /\\[a-zA-Z@]*(?:cite[a-zA-Z@]*|bibentry|entrydata|ifentry(?:seen|inbib|category|keyword)|input)\b/i.test(source.slice(m.index, parsed.next))) {
      throw new RenameBlocked('complex').at(file, m.index);
    }
    if (!parsed.entry || parsed.keyAt === undefined) continue;
    const { key } = parsed.entry;
    if (seen.has(key)) throw new RenameBlocked('ambiguous').at(file, parsed.keyAt);
    if (seen.size >= 60_000) throw new RenameBlocked('limit');
    seen.add(key);
    record(key, { from: parsed.keyAt, to: parsed.keyAt + key.length, kind: 'definition' });
    for (const [name, span] of fields) {
      if (!/^(?:crossref|xref|related|xdata|entryset|ids)$/.test(name)) continue;
      if (span.kind !== '{' && span.kind !== '"') throw new RenameBlocked('complex').at(file, span.from);
      const start = span.from + 1;
      try {
        keys(source.slice(start, span.to - 1), start, name === 'ids' ? 'alias' : 'link', record);
      } catch (error) {
        if (error instanceof RenameBlocked) throw error.at(file, span.from);
        throw error;
      }
    }
  }
}

export interface RenamePlan {
  targets: RenameTarget[];
  keys: Set<string>;
  count: number;
}

export function checkKey(plan: RenamePlan, from: string, to: string) {
  if (!allowedKey(to) || from === to) throw new RenameBlocked('invalid');
  if (plan.keys.has(to.toLowerCase())) throw new RenameBlocked('duplicate');
}

/** Reparse the staged document before publishing any of the project tabs. */
export function verifyRenamedSource(file: RenameTarget, text: string, from: string, to: string) {
  const expected = new Map<number, RenameSpan['kind']>();
  let oldCursor = 0, cursor = 0;
  for (const span of file.spans) {
    const next = cursor + span.from - oldCursor;
    if (span.from < oldCursor || file.text.slice(span.from, span.to) !== from ||
        file.text.slice(oldCursor, span.from) !== text.slice(cursor, next) ||
        !text.startsWith(to, next)) throw new RenameBlocked('changed');
    expected.set(next, span.kind);
    cursor = next + to.length;
    oldCursor = span.to;
  }
  if (file.text.slice(oldCursor) !== text.slice(cursor)) throw new RenameBlocked('changed');
  const updated = { filePath: file.filePath, text };
  const record = (name: string, span: RenameSpan) => {
    if (name === from) throw new RenameBlocked('changed');
    if (name !== to) return;
    if (expected.get(span.from) !== span.kind || !expected.delete(span.from)) throw new RenameBlocked('changed');
  };
  if (/\.bib$/i.test(file.filePath)) inspectBibliography(updated, record);
  else parseTex(updated, () => {}, () => {}, record, '');
  if (expected.size) throw new RenameBlocked('changed');
}

/** Follow only literal input/import links, never scan arbitrary neighbouring manuscripts. */
export async function planBibRename(root: string, selected: string, oldKey: string,
                                    read: (filePath: string) => Promise<ProjectText>): Promise<RenamePlan> {
  if (!allowedKey(oldKey)) throw new RenameBlocked('invalid');
  root = slashPath(root);
  selected = slashPath(selected);
  const dir = root.slice(0, root.lastIndexOf('/') + 1);
  if (!/^(?:[a-zA-Z]:)?\/.+\.(?:tex|ltx)$/i.test(root) || !dir || !selected.startsWith(dir) ||
      selected.includes('\\') || !/\.bib$/i.test(selected) ||
      selected.slice(dir.length).split('/').some(p => !p || p.startsWith('.') || /[:\x00-\x1f]/.test(p))) {
    throw new RenameBlocked('root');
  }
  const seen = new Set<string>();
  const sources = new Map([[root, '']]);
  const bibs = new Set<string>();
  let total = 0;
  const take = async (filePath: string) => {
    if (seen.has(filePath.toLowerCase())) throw new RenameBlocked('ambiguous');
    if (seen.size >= 160) throw new RenameBlocked('limit');
    seen.add(filePath.toLowerCase());
    let result: ProjectText;
    try { result = await read(filePath); }
    catch (err) {
      const failure = err instanceof RenameBlocked ? err : new RenameBlocked('unreadable');
      failure.filePath = filePath;
      throw failure;
    }
    if (slashPath(result.filePath) !== filePath) throw new RenameBlocked('changed');
    if ((total += result.text.length) > 16_000_000) throw new RenameBlocked('limit');
    return { ...result, filePath, spans: [] as RenameSpan[] };
  };
  const targets: RenameTarget[] = [], names = new Set<string>(), definitions = new Set<string>();
  let defs = 0, count = 0;
  const collect = (file: RenameTarget) => (name: string, span: RenameSpan) => {
    const lower = name.toLowerCase();
    if (names.size >= 100_000 && !names.has(lower)) throw new RenameBlocked('limit');
    names.add(lower);
    if (span.kind === 'definition' || span.kind === 'alias') {
      if (definitions.has(lower)) throw new RenameBlocked('ambiguous').at(file, span.from);
      definitions.add(lower);
    }
    if (lower !== oldKey.toLowerCase()) return;
    if (span.kind === 'alias' || name !== oldKey || file.text.slice(span.from, span.to) !== oldKey) throw new RenameBlocked('ambiguous').at(file, span.from);
    if (span.kind === 'definition') {
      if (file.filePath !== selected || ++defs !== 1) throw new RenameBlocked('ambiguous').at(file, span.from);
    }
    if (++count > 50_000) throw new RenameBlocked('limit');
    if (!file.spans.length) targets.push(file);
    file.spans.push(span);
  };
  const resources = { labelled: false, section: false };
  for (const [filePath, prefix] of sources) {
    const source = await take(filePath);
    // A conflicting or malformed hint may point to a different project.
    // Never use the hint as authorization to traverse another directory.
    const master = /^[ \t]*%[ \t]*![ \t]*tex[ \t]+root[ \t]*=/im.exec(source.text.slice(0, 8192));
    if (master && magicRootPath(filePath, source.text) !== root) throw new RenameBlocked('root').at(source, master.index);
    parseTex(source, (name, base) => {
      const resolved = dir + name;
      if (sources.has(resolved) && sources.get(resolved) !== base) throw new RenameBlocked('ambiguous');
      if (sources.size >= 160 && !sources.has(resolved)) throw new RenameBlocked('limit');
      sources.set(resolved, base);
    }, name => {
      if (bibs.size >= 24 && !bibs.has(dir + name)) throw new RenameBlocked('limit');
      bibs.add(dir + name);
    }, collect(source), prefix, filePath === root, resources);
  }
  if (!bibs.size) bibs.add(selected);
  if (!bibs.has(selected)) throw new RenameBlocked('root');
  for (const filePath of bibs) {
    const file = await take(filePath);
    inspectBibliography(file, collect(file));
  }
  if (defs !== 1) throw new RenameBlocked('ambiguous');
  for (const file of targets) {
    file.spans.sort((a, b) => a.from - b.from);
    let start = 0, line = 1, nextBreak = file.text.indexOf('\n'), previousEnd = 0;
    for (const span of file.spans) {
      if (span.from < previousEnd) throw new RenameBlocked('complex');
      while (nextBreak >= 0 && nextBreak < span.from) {
        start = nextBreak + 1;
        nextBreak = file.text.indexOf('\n', start);
        line++;
      }
      span.line = line;
      span.column = span.from - start + 1;
      previousEnd = span.to;
    }
  }
  return { targets, keys: names, count };
}
