import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath, joinPlatformPath, normalizePathForCompare } from '../../bridge/platform';
import { getCurrentLang, t } from '../../ui/i18n';
import { macroDeclarationHint, projectChild, projectCoverage, projectSource, recordIssue, SourceOccurrences, type ProjectRequest } from '../paperMap/texScan';
import type { ProjectCoverage, ProjectIssue, ProjectScope } from '../paperMap/types';

export interface ArticleSection {
  title: string; level: 1 | 2 | 3; filePath: string; line: number; endLine: number;
  cmd?: string; starred?: boolean; isPreamble?: boolean; isAbstract?: boolean; isExternal: boolean;
}
export interface ArticleTheoremObj {
  id: string; env: string; displayKind: string; title: string; label: string;
  filePath: string; startLine: number; endLine: number; sectionTitle: string; sourceExcerpt: string;
  sectionIndex?: number;
  linkedProofLine?: number;
  linkedProofFile?: string;
  refSites?: { filePath: string; line: number; label: string }[];
}
export interface ArticleStructure {
  coverage?: ProjectCoverage;
  macroFiles?: string[];
  isMultiUnitArticle: boolean; isMultiFile: boolean; rootPath: string; files: string[];
  sections: ArticleSection[]; theorems: ArticleTheoremObj[]; customEnvLabels: Record<string, string>;
}

const DEFAULT_ENV_LABELS_ZH: Record<string, string> = {
  theorem: '定理', thm: '定理', lemma: '引理', lem: '引理', proposition: '命题', prop: '命题',
  corollary: '推论', cor: '推论', definition: '定义', defn: '定义', def: '定义',
  remark: '注记', rem: '注记', example: '例', ex: '例', proof: '证明', assumption: '假设', claim: '断言', conjecture: '猜想',
};
const DEFAULT_ENV_LABELS_EN: Record<string, string> = {
  theorem: 'Theorem', thm: 'Theorem', lemma: 'Lemma', lem: 'Lemma', proposition: 'Proposition', prop: 'Proposition',
  corollary: 'Corollary', cor: 'Corollary', definition: 'Definition', defn: 'Definition', def: 'Definition',
  remark: 'Remark', rem: 'Remark', example: 'Example', ex: 'Example', proof: 'Proof', assumption: 'Assumption', claim: 'Claim', conjecture: 'Conjecture',
};

const SEC_RE = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(?![a-zA-Z@])\s*(\*)?/;
const BEGIN_ENV_RE = /^\s*\\begin\s*\{([a-zA-Z0-9_*-]+)\}\s*(?:\[([^\]]*)\])?/;
const REF_RE = /\\\\|\\verb\*?([^\w\s]).*?\1|\\(?:ref|eqref|pageref|[cC](?:page)?ref|[vV]ref|[aA]utoref|[nN]ameref)\*?\s*\{([^{}]+)\}/g;

type ParsedFileEvent =
  | { kind: 'section'; section: ArticleSection }
  | { kind: 'theorem'; theorem: ArticleTheoremObj; inheritSection: boolean }
  | ProjectRequest;

interface ArticleOptions {
  scope?: ProjectScope;
  // An independently authorized tool snapshot cannot share cached UI data.
  transient?: boolean;
}

interface CachedParsedFile {
  hasMacros: boolean;
  content: string;
  envSig: string;
  langKey: 'en' | 'zh';
  isRoot: boolean;
  rootHasDocClass: boolean;
  refs: Map<string, number[]>;
  nearby: Map<number, number>;
  events: ParsedFileEvent[];
}

interface CachedRootPreamble {
  content: string;
  langKey: 'en' | 'zh';
  isBeamer: boolean;
  rootHasDocClass: boolean;
  envSig: string;
  customEnvLabels: Record<string, string>;
}

interface CachedNativeFile {
  mtimeMs: number;
  size: number;
  content: string;
}

interface NativeFileStat {
  exists: boolean;
  mtimeMs?: number;
  size?: number;
}

const MAX_INCLUDE_DEPTH = 16;
const MAX_INCLUDED_FILES = 128;
const READ_BATCH_SIZE = 16;
const MAX_INCLUDED_UNITS = 8_000_000; // UTF-16 code units across all child sources
const MAX_CACHEABLE_FILE_UNITS = 2_000_000;
const MAX_PREAMBLE_CACHE = 32;

const parsedFileCache = new Map<string, CachedParsedFile>();
const rootPreambleCache = new Map<string, CachedRootPreamble>();
const nativeFileContentCache = new Map<string, CachedNativeFile>();
let cacheGeneration = 0;
const inFlightStructureCalls = new Map<string, {
  content: string;
  readFileFn: ((absPath: string) => Promise<string | null>) | undefined;
  promise: Promise<ArticleStructure>;
}>();

export function clearArticleParseCache(): void {
  cacheGeneration++;
  inFlightStructureCalls.clear();
  parsedFileCache.clear();
  rootPreambleCache.clear();
  nativeFileContentCache.clear();
}

// More small chapters can stay hot without increasing retained source text.
// Only insertions need to check the total; hits just refresh the LRU order.
function storeSource<T extends { content: string }>(cache: Map<string, T>, key: string, entry: T, maxFiles: number): void {
  cache.delete(key);
  let units = entry.content.length;
  if (units > MAX_CACHEABLE_FILE_UNITS) return;
  for (const item of cache.values()) units += item.content.length;
  for (const [oldKey, old] of cache) {
    if (cache.size < maxFiles && units <= MAX_INCLUDED_UNITS + MAX_CACHEABLE_FILE_UNITS) break;
    units -= old.content.length;
    cache.delete(oldKey);
  }
  cache.set(key, entry);
}

const dirOf = (p: string) => dirnamePath(p);

function resolveTexInclude(baseDir: string, raw: string): string {
  if (raw.length > 4096 || raw.includes('\0')) return '';
  const c = raw.trim().replace(/^["']|["']$/g, '');
  if (!baseDir || !c || c.includes(':') || c.startsWith('/') || c.startsWith('\\')) return '';
  const parts = c.replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p === '.')) return '';
  const joined = joinPlatformPath(baseDir, ...parts);
  const normBase = normalizePathForCompare(baseDir).replace(/\/+$/, '') + '/';
  return normalizePathForCompare(joined).startsWith(normBase) ? joined : '';
}

function stripLineComment(line: string): string {
  const pct = line.indexOf('%');
  if (pct === -1) return line;
  for (let i = pct; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) return line.slice(0, i);
    }
  }
  return line;
}


// The ordinary outline must stay cheap when the full paper graph is closed.
// Read only a heading's own arguments and bound recovery on incomplete input.
function headingTitle(lines: string[], line: number, code: string, offset: number): string | null {
  let depth = 0, optional = false, title = '', budget = 8192;
  for (let i = line; i < lines.length && i < line + 24 && budget > 0; ++i) {
    if (i > line) {
      if (depth && !optional && code.length === lines[i - 1].length) title += ' ';
      code = stripLineComment(lines[i].slice(0, budget));
      offset = 0;
    }
    const stop = Math.min(code.length, offset + budget);
    budget -= stop - offset;
    let start = offset;
    for (let pos = offset; pos < stop; pos++) {
      const ch = code[pos];
      if (!depth && !optional) {
        if (ch === '[') optional = true;
        else if (ch === '{') { depth++; start = pos + 1; }
        else if (!/\s/.test(ch)) return null;
      } else if (ch === '\\') pos++;
      else if (ch === '{') depth++;
      else if (optional && ch === ']' && !depth) optional = false;
      else if (ch === '}' && depth) {
        if (--depth || optional) continue;
        return (title + code.slice(start, pos))
          .replace(/\\(?:label|index|thanks|footnote|[a-zA-Z]*cite[a-z]*)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{[^{}]*\}/g, ' ')
          .replace(/\\texorpdfstring\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
          .replace(/\\(LaTeX|TeX)\b/g, '$1').replace(/\\[a-zA-Z]+\s*/g, '')
          .replace(/\\([%$#&_])/g, '$1').replace(/[{}]/g, '').replace(/[~\s]+/g, ' ').trim() || t('editor.untitled');
      }
    }
    if (depth && !optional) title += code.slice(start, stop);
  }
  return null;
}

interface LexicalFile {
  lines: string[];
  code: string[];
  requests: ProjectRequest[];
}

function indexSource(content: string): LexicalFile {
  const lines = content.split('\n');
  const { masked, requests } = projectSource(content);
  return { lines, code: masked === content ? lines : masked.split('\n'), requests };
}

function extractRootPreambleMeta(
  activeFilePath: string,
  activeContent: string,
  langKey: 'en' | 'zh',
  cacheable: boolean,
): { meta: CachedRootPreamble; prepared?: LexicalFile } {
  const pKey = `${activeFilePath.toLowerCase()}|${langKey}`;
  const cached = cacheable && activeFilePath ? rootPreambleCache.get(pKey) : undefined;
  if (cached && cached.content === activeContent && cached.langKey === langKey) {
    rootPreambleCache.delete(pKey);
    rootPreambleCache.set(pKey, cached);
    return { meta: cached };
  }

  const customEnvLabels: Record<string, string> = Object.assign(Object.create(null), langKey === 'en' ? DEFAULT_ENV_LABELS_EN : DEFAULT_ENV_LABELS_ZH);
  const prepared = indexSource(activeContent);
  const rootLines = prepared.code;
  let isBeamer = false;
  let rootHasDocClass = false;
  const customEnvPairs: string[] = [];

  for (let i = 0; i < rootLines.length; i++) {
    const code = rootLines[i];
    if (code.indexOf('\\') === -1) continue;
    if (code.includes('\\begin{document}') && /\\begin\{document\}/.test(code)) break;
    if (!rootHasDocClass && code.includes('\\documentclass') && /\\documentclass(?:\[[^\]]*\])?\{/.test(code)) {
      rootHasDocClass = true;
      if (/\\documentclass(?:\[[^\]]*\])?\{(?:ctex)?beamer\}/.test(code)) isBeamer = true;
    }
    if (code.includes('\\newtheorem')) {
      for (const m of code.matchAll(/\\newtheorem\*?\s*\{([a-zA-Z0-9_*-]+)\}\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g)) {
        const cleanLabel = m[2].replace(/\\[a-zA-Z]+\s*/g, '').trim() || m[1];
        customEnvLabels[m[1]] = cleanLabel;
        customEnvPairs.push(`${m[1]}=${cleanLabel}`);
      }
    }
  }

  const meta: CachedRootPreamble = {
    content: activeContent,
    langKey,
    isBeamer,
    rootHasDocClass,
    envSig: customEnvPairs.join('|'),
    customEnvLabels,
  };

  if (cacheable && activeFilePath) storeSource(rootPreambleCache, pKey, meta, MAX_PREAMBLE_CACHE);

  return { meta, prepared };
}

function parseSingleArticleFile(
  filePath: string,
  content: string,
  prepared: LexicalFile | undefined,
  isRoot: boolean,
  rootHasDocClass: boolean,
  customEnvLabels: Record<string, string>,
  envSig: string,
  langKey: 'en' | 'zh',
  cacheable: boolean,
): CachedParsedFile {
  const cacheKey = `${filePath}|${isRoot ? '1' : '0'}`;
  const cached = cacheable && filePath ? parsedFileCache.get(cacheKey) : undefined;
  if (
    cached &&
    cached.content === content &&
    cached.envSig === envSig &&
    cached.langKey === langKey &&
    cached.rootHasDocClass === rootHasDocClass
  ) {
    parsedFileCache.delete(cacheKey);
    parsedFileCache.set(cacheKey, cached);
    return cached;
  }

  const events: ParsedFileEvent[] = [];
  const { lines, code: lexical, requests } = prepared ?? indexSource(content);
  let next = 0;
  const refs = new Map<string, number[]>(), nearby = new Map<number, number>();
  let candidate: ArticleTheoremObj | undefined, gap = 0;
  const fileSections: ArticleSection[] = [];
  let localSection: string | null = isRoot ? t('preambleLabel') : null;

  if (isRoot && rootHasDocClass) {
    const preSec: ArticleSection = {
      title: t('preambleLabel'),
      level: 1,
      filePath,
      line: 1,
      endLine: lines.length,
      isPreamble: true,
      isExternal: false,
    };
    fileSections.push(preSec);
    events.push({ kind: 'section', section: preSec });
  }

  const open: ArticleTheoremObj[] = [];
  let abstract: ArticleSection | undefined;
  const finishTheoremLine = (code: string, line: number) => {
    const obj = open.at(-1);
    if (!obj) return;
    const end = code.indexOf('\\end{' + obj.env + '}');
    if (!obj.label && code.includes('\\label{')) {
      const label = /\\label\{([^}]+)\}/.exec(end < 0 ? code : code.slice(0, end));
      if (label) {
        obj.label = label[1].trim();
        obj.id += obj.label;
      }
    }
    if (end < 0) return;
    open.pop();
    obj.endLine = line;
    obj.sourceExcerpt = lines.slice(obj.startLine - 1, Math.min(line, obj.startLine + 39)).join('\n');
    if (/^(?:theorem|thm|lemma|lem|proposition|prop|corollary|cor)\*?$/.test(obj.env)) {
      candidate = obj;
      gap = 0;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    while (next < requests.length && requests[next].line <= i) {
      events.push(requests[next++]);
      candidate = undefined;
    }
    const code = lexical[i];
    if (candidate && i >= candidate.endLine && code.trim() && ++gap > 6) candidate = undefined;
    const codeBsIdx = code.indexOf('\\');
    if (codeBsIdx === -1) continue;
    if (/^\s*\\(?:endinput\b|end\s*\{document\})/.test(code)) break;

    const hasBegin = code.includes('\\begin');
    if (code.includes('ref')) {
      for (const hit of code.matchAll(REF_RE)) {
        if (!hit[2]) continue;
        for (const key of hit[2].split(',')) {
          const label = key.trim();
          if (!label) continue;
          const sites = refs.get(label) ?? [];
          if (sites.length < 24 && sites.at(-1) !== i + 1) sites.push(i + 1);
          refs.set(label, sites);
        }
      }
    }
    if (abstract && code.includes('\\end{abstract}')) {
      abstract.endLine = i + 1;
      abstract = undefined;
    }
    if (hasBegin) {
      const bm = BEGIN_ENV_RE.exec(code);
      if (bm?.[1] === 'abstract') {
        candidate = undefined;
        abstract = { title: t('article.abstract'), level: 1, filePath, line: i + 1, endLine: i + 1, isAbstract: true, isExternal: !isRoot };
        events.push({ kind: 'section', section: abstract });
        if (code.includes('\\end{abstract}')) abstract = undefined;
        continue;
      }
      if (bm && Object.hasOwn(customEnvLabels, bm[1])) {
        const env = bm[1];
        const theorem: ArticleTheoremObj = {
          id: `${filePath}:${i + 1}:${env}:`, env, displayKind: customEnvLabels[env],
          title: (bm[2] || '').trim(), label: '', filePath, startLine: i + 1, endLine: i + 1,
          sectionTitle: localSection ?? t('preambleLabel'), sourceExcerpt: lines[i],
        };
        if (env === 'proof' && candidate) nearby.set(i + 1, candidate.startLine);
        candidate = undefined;
        open.push(theorem);
        finishTheoremLine(code, i + 1);
        events.push({ kind: 'theorem', inheritSection: localSection === null, theorem });
        continue;
      }
    }
    finishTheoremLine(code, i + 1);

    // Fast pre-filter for sectioning and include commands
    const chAfterBs = code.charCodeAt(codeBsIdx + 1);
    if (chAfterBs === 115 || chAfterBs === 99 || chAfterBs === 112) { // 's', 'c', 'p'
      const sm = SEC_RE.exec(code);
      if (sm) {
        const title = headingTitle(lexical, i, code, sm[0].length);
        if (title === null) continue;
        candidate = undefined;
        const level: 1 | 2 | 3 = sm[1] === 'part' || sm[1] === 'chapter' || sm[1] === 'section' ? 1 : sm[1] === 'subsection' ? 2 : 3;
        localSection = title;
        const secObj: ArticleSection = {
          title,
          level,
          filePath,
          line: i + 1,
          endLine: lines.length,
          cmd: sm[1],
          starred: Boolean(sm[2]),
          isExternal: !isRoot,
        };
        fileSections.push(secObj);
        events.push({ kind: 'section', section: secObj });
      }
    }

  }
  while (next < requests.length) events.push(requests[next++]);

  for (let k = 0; k < fileSections.length; k++) {
    fileSections[k].endLine = k + 1 < fileSections.length
      ? Math.max(fileSections[k].line, fileSections[k + 1].line - 1)
      : lines.length;
  }

  const entry: CachedParsedFile = {
    hasMacros: macroDeclarationHint.test(content),
    content,
    envSig,
    langKey,
    isRoot,
    rootHasDocClass,
    events, refs, nearby,
  };

  if (cacheable && filePath) storeSource(parsedFileCache, cacheKey, entry, MAX_INCLUDED_FILES + 1);

  return entry;
}

async function readChildrenBatchNative(paths: string[], epoch: number): Promise<(string | null)[]> {
  if (epoch !== cacheGeneration) return paths.map(() => null);
  const out = new Map<string, string | null>();
  const cachedPaths: string[] = [];
  const coldPaths: string[] = [];
  for (const p of paths) {
    if (nativeFileContentCache.has(p.toLowerCase())) cachedPaths.push(p);
    else coldPaths.push(p);
  }

  const needsRead: string[] = [...coldPaths];
  if (cachedPaths.length > 0) {
    const stats = await bridge.invoke<NativeFileStat[]>('file.statMany', { paths: cachedPaths }).catch(() => []);
    if (epoch !== cacheGeneration) return paths.map(() => null);
    for (let i = 0; i < cachedPaths.length; i++) {
      const p = cachedPaths[i];
      const k = p.toLowerCase();
      const st = stats[i];
      const cached = nativeFileContentCache.get(k);
      if (st?.exists && cached && st.mtimeMs === cached.mtimeMs && st.size === cached.size) {
        nativeFileContentCache.delete(k);
        nativeFileContentCache.set(k, cached);
        out.set(k, cached.content);
      } else if (st && !st.exists) {
        nativeFileContentCache.delete(k);
        out.set(k, null);
      } else {
        needsRead.push(p);
      }
    }
  }

  if (needsRead.length > 0) {
    const reads = await Promise.all(
      needsRead.map(async (p) => {
        const res = await bridge.invoke<{ content?: string; stat?: NativeFileStat }>('file.read', { path: p }).catch(() => null);
        return { p, res };
      }),
    );
    if (epoch !== cacheGeneration) return paths.map(() => null);
    for (const { p, res } of reads) {
      const k = p.toLowerCase();
      if (res?.content != null) {
        const st = res.stat;
        if (st?.exists) {
          storeSource(nativeFileContentCache, k, {
            mtimeMs: st.mtimeMs || 0, size: st.size || 0, content: res.content,
          }, MAX_INCLUDED_FILES);
        }
        out.set(k, res.content);
      } else {
        nativeFileContentCache.delete(k);
        out.set(k, null);
      }
    }
  }

  return paths.map(path => out.get(path.toLowerCase()) ?? null);
}

async function runAnalyzeArticleStructure(
  activeFilePath: string,
  activeContent: string,
  langKey: 'en' | 'zh',
  readFileFn?: (absPath: string) => Promise<string | null>,
  options: ArticleOptions = {},
): Promise<ArticleStructure> {
  const epoch = cacheGeneration;
  const { meta, prepared } = extractRootPreambleMeta(activeFilePath, activeContent, langKey, !options.transient);
  const { isBeamer, rootHasDocClass, envSig, customEnvLabels } = meta;

  const sections: ArticleSection[] = [];
  const theorems: ArticleTheoremObj[] = [];
  const sources = new Map<string, Pick<CachedParsedFile, 'refs' | 'nearby'>>();
  const byLabel = new Map<string, ArticleTheoremObj | null>();
  const byLine = new Map<string, ArticleTheoremObj>();
  const emitTheorem = (ev: Extract<ParsedFileEvent, {kind: 'theorem'}>, sectionTitle: string) => {
    // Always decorate a copy. The same cached chapter may belong to different roots.
    const obj = { ...ev.theorem, sectionTitle, sectionIndex: sections.length - 1 };
    theorems.push(obj);
    if (obj.env === 'proof') return;
    if (obj.label) byLabel.set(obj.label, byLabel.has(obj.label) ? null : obj);
    byLine.set(obj.filePath + ':' + obj.startLine, obj);
  };
  const coverage = projectCoverage(options.scope);
  const files = coverage.files;
  const macroFiles: string[] = [];
  const baseDir = activeFilePath ? dirOf(activeFilePath) : '';
  const canReadExternal = Boolean(baseDir && (readFileFn || bridge.isNative));
  const keyOf = (file: string) => options.transient || file.startsWith('/') ? file : file.toLowerCase();
  let filter: Set<string> | undefined;
  const occurrences = new SourceOccurrences();
  const limited = new Set<string>();
  // Reserve each path once for the whole traversal, including failed reads.
  // A null entry also breaks cycles and releases consumed prefetch buffers.
  const prefetched = new Map<string, string | null>([[keyOf(activeFilePath), null]]);
  let remainingUnits = MAX_INCLUDED_UNITS;

  const prefetch = async (events: ParsedFileEvent[], start: number, first: string, prefix: string): Promise<void> => {
    const paths = [first];
    prefetched.set(keyOf(first), null);
    for (let i = start + 1; i < events.length && paths.length < READ_BATCH_SIZE && prefetched.size <= MAX_INCLUDED_FILES; i++) {
      const ev = events[i];
      if (ev.kind !== 'include') continue;
      if (ev.filter) break;
      const target = projectChild(ev, prefix, filter);
      if (!target || target.excluded && options.scope === 'compile') continue;
      const child = resolveTexInclude(baseDir, target.suffix);
      const key = keyOf(child);
      if (!child || prefetched.has(key)) continue;
      prefetched.set(key, null);
      paths.push(child);
    }
    const contents = readFileFn
      ? await Promise.all(paths.map(path => readFileFn(path).catch(() => null)))
      : await readChildrenBatchNative(paths, epoch);
    // Charge in source order, independent of which read finished first.
    for (let i = 0; i < paths.length; i++) {
      const content = contents[i];
      if (content == null) continue;
      if (content.length > remainingUnits) {
        remainingUnits = 0;
        for (const path of paths.slice(i)) limited.add(keyOf(path));
        break;
      }
      remainingUnits -= content.length;
      prefetched.set(keyOf(paths[i]), content);
    }
  };

  let currentSection = t('preambleLabel');
  let inChapter = false;
  const scanFile = async (filePath: string, content: string, depth: number, prefix = '', active = true, conditional = false): Promise<void> => {
    const isRoot = depth === 0;
    const parsed = parseSingleArticleFile(
      filePath, content, isRoot ? prepared : undefined, isRoot, rootHasDocClass, customEnvLabels, envSig, langKey,
      !options.transient && epoch === cacheGeneration,
    );
    if (filePath) {
      files.push(filePath);
      if (!isRoot && active && !conditional && parsed.hasMacros) macroFiles.push(filePath);
      (!active ? coverage.excludedFiles : conditional ? coverage.conditionalFiles : coverage.activeFiles).push(filePath);
    }
    occurrences.enter(keyOf(filePath));
    sources.set(filePath, { refs: parsed.refs, nearby: parsed.nearby });
    for (let i = 0; i < parsed.events.length; i++) {
      const ev = parsed.events[i];
      if (ev.kind === 'section') {
        const section = { ...ev.section };
        if (section.cmd === 'chapter') inChapter = true;
        else if (section.cmd === 'part') inChapter = false;
        else if (inChapter && section.cmd === 'section') section.level = 2;
        else if (inChapter && section.cmd === 'subsection') section.level = 3;
        sections.push(section);
        if (!ev.section.isAbstract) currentSection = ev.section.title;
      } else if (ev.kind === 'theorem') {
        emitTheorem(ev, currentSection);
      } else {
        const issue = (reason: ProjectIssue['reason']) =>
          recordIssue(coverage, { reason, filePath, line: ev.line, command: ev.command, target: ev.target });
        if (ev.problem) { issue(ev.problem); continue; }
        if (ev.filter) { if (active && !conditional) filter = new Set(ev.filter); continue; }
        if (ev.conditional) issue('conditional');
        const target = projectChild(ev, prefix, filter);
        if (!target) { issue('dynamic'); continue; }
        if (!canReadExternal) { issue('local'); continue; }
        const child = resolveTexInclude(baseDir, target.suffix);
        if (!child) { issue('dynamic'); continue; }
        if (target.excluded && options.scope === 'compile') {
          if (coverage.excludedFiles.length < MAX_INCLUDED_FILES && !coverage.excludedFiles.includes(child)) coverage.excludedFiles.push(child);
          continue;
        }
        if (depth >= MAX_INCLUDE_DEPTH) { issue('budget'); continue; }
        const key = keyOf(child);
        const prior = occurrences.revisit(key);
        if (prior) { issue(prior); continue; }
        if (!prefetched.has(key)) {
          if (!remainingUnits || prefetched.size > MAX_INCLUDED_FILES) { issue('budget'); continue; }
          await prefetch(parsed.events, i, child, prefix);
        }
        const text = prefetched.get(key);
        if (text == null) { issue(limited.has(key) ? 'budget' : 'unread'); continue; }
        prefetched.set(key, null);
        await scanFile(child, text, depth + 1, target.prefix, active && !target.excluded, conditional || !!ev.conditional);
      }
    }
    occurrences.leave(keyOf(filePath));
  };

  await scanFile(activeFilePath, activeContent, 0);
  if (occurrences.repeated.size) {
    for (const obj of theorems) {
      if (obj.label && occurrences.repeated.has(keyOf(obj.filePath))) byLabel.set(obj.label, null);
    }
  }
  for (const [filePath, parsed] of sources) {
    for (const [label, lines] of parsed.refs) {
      const target = byLabel.get(label);
      if (!target) continue;
      const sites = target.refSites ??= [];
      for (const line of lines) {
        if (sites.length === 24) break;
        sites.push({ filePath, line, label });
      }
    }
  }
  // Explicit references take precedence over adjacent proofs.
  for (const explicit of [true, false]) {
    for (const proof of theorems) {
      if (proof.env !== 'proof') continue;
      let ref: string | undefined;
      if (proof.title.includes('ref')) {
        for (const match of proof.title.matchAll(REF_RE)) {
          if (match[2]) { ref = match[2].trim(); break; }
        }
      }
      if (!!ref !== explicit) continue;
      const target = ref ? byLabel.get(ref)
        : byLine.get(proof.filePath + ':' + sources.get(proof.filePath)?.nearby.get(proof.startLine));
      if (target && !target.linkedProofLine) {
        target.linkedProofFile = proof.filePath;
        target.linkedProofLine = proof.startLine;
      }
    }
  }
  return {
    isMultiUnitArticle: !isBeamer && sections.filter((s) => !s.isPreamble && !s.isAbstract && s.level === 1).length >= 2,
    isMultiFile: files.length > 1,
    rootPath: activeFilePath,
    coverage,
    macroFiles,
    files,
    sections,
    theorems,
    customEnvLabels: { ...customEnvLabels },
  };
}

export async function analyzeArticleStructure(
  activeFilePath: string,
  activeContent: string,
  readFileFn?: (absPath: string) => Promise<string | null>,
  options: ArticleOptions = {},
): Promise<ArticleStructure> {
  const langKey: 'en' | 'zh' = getCurrentLang();
  const inflightKey = activeFilePath && !options.transient ? `${activeFilePath}|${langKey}|${options.scope || 'project'}` : '';
  if (inflightKey) {
    const active = inFlightStructureCalls.get(inflightKey);
    if (active && active.content === activeContent && active.readFileFn === readFileFn) {
      return active.promise;
    }
  }
  const promise = runAnalyzeArticleStructure(activeFilePath, activeContent, langKey, readFileFn, options);
  if (inflightKey) {
    inFlightStructureCalls.set(inflightKey, { content: activeContent, readFileFn, promise });
    const release = () => {
      const cur = inFlightStructureCalls.get(inflightKey);
      if (cur?.promise === promise) inFlightStructureCalls.delete(inflightKey);
    };
    void promise.then(release, release);
  }
  return promise;
}

export function findTheoremAtLine(structure: ArticleStructure | null, filePath: string, lineNo: number): ArticleTheoremObj | null {
  return structure?.theorems.find((o) => o.filePath.toLowerCase() === filePath.toLowerCase() && lineNo >= o.startLine && lineNo <= o.endLine) || null;
}
