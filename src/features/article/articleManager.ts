import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath, joinPlatformPath, normalizePathForCompare } from '../../bridge/platform';
import { L, isEnUi } from '../../ui/i18n';

export interface ArticleSection {
  title: string; level: 1 | 2 | 3; filePath: string; line: number; endLine: number;
  cmd?: string; starred?: boolean; isPreamble?: boolean; isAbstract?: boolean; isExternal: boolean;
}
export interface ArticleTheoremObj {
  id: string; env: string; displayKind: string; title: string; label: string;
  filePath: string; startLine: number; endLine: number; sectionTitle: string; sourceExcerpt: string;
}
export interface ArticleStructure {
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

const SEC_RE = /^\s*\\(part|chapter|section|subsection|subsubsection)(\*)?(?:\[[^\]]*\])?\{([^}]*)\}/;
const INPUT_RE = /^\s*\\(input|include|subfile)\{([^}]+)\}/;
const BEGIN_ENV_RE = /^\s*\\begin\{([a-zA-Z0-9_*]+)\}(?:\[([^\]]*)\])?/;
const LITERAL_BEGIN_RE = /\\begin\{((?:verbatim|lstlisting|minted)\*?)\}/;

type ParsedFileEvent =
  | { kind: 'section'; section: ArticleSection }
  | { kind: 'theorem'; theorem: ArticleTheoremObj; inheritSection: boolean }
  | { kind: 'include'; rawTarget: string };

interface CachedParsedFile {
  content: string;
  envSig: string;
  langKey: 'en' | 'zh';
  isRoot: boolean;
  rootHasDocClass: boolean;
  hasIncludes: boolean;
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

const MAX_PARSED_FILE_CACHE = 96;
const MAX_PREAMBLE_CACHE = 32;
const MAX_NATIVE_CONTENT_CACHE = 96;
const MAX_NATIVE_CONTENT_BYTES = 16_000_000;

const parsedFileCache = new Map<string, CachedParsedFile>();
const rootPreambleCache = new Map<string, CachedRootPreamble>();
const nativeFileContentCache = new Map<string, CachedNativeFile>();
const inFlightStructureCalls = new Map<string, {
  content: string;
  readFileFn: ((absPath: string) => Promise<string | null>) | undefined;
  promise: Promise<ArticleStructure>;
}>();

export function clearArticleParseCache(): void {
  parsedFileCache.clear();
  rootPreambleCache.clear();
  nativeFileContentCache.clear();
}

const dirOf = (p: string) => dirnamePath(p);

function resolveTexInclude(baseDir: string, raw: string): string {
  const c = raw.trim().replace(/^["']|["']$/g, '');
  if (!baseDir || !c || c.includes(':') || c.startsWith('/') || c.startsWith('\\')) return '';
  const withExt = /\.[a-zA-Z0-9]+$/.test(c) ? c : `${c}.tex`;
  const parts = withExt.replace(/\\/g, '/').split('/').filter(Boolean);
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

function extractRootPreambleMeta(
  activeFilePath: string,
  activeContent: string,
  langKey: 'en' | 'zh',
): { meta: CachedRootPreamble; rootLines: string[] | null } {
  const pKey = `${activeFilePath.toLowerCase()}|${langKey}`;
  const cached = activeFilePath ? rootPreambleCache.get(pKey) : undefined;
  if (cached && cached.content === activeContent && cached.langKey === langKey) {
    rootPreambleCache.delete(pKey);
    rootPreambleCache.set(pKey, cached);
    return { meta: cached, rootLines: null };
  }

  const customEnvLabels: Record<string, string> = { ...(langKey === 'en' ? DEFAULT_ENV_LABELS_EN : DEFAULT_ENV_LABELS_ZH) };
  const rootLines = activeContent.split('\n');
  let isBeamer = false;
  let rootHasDocClass = false;
  const customEnvPairs: string[] = [];

  for (let i = 0; i < rootLines.length; i++) {
    const raw = rootLines[i];
    if (raw.indexOf('\\') === -1) continue;
    const code = raw.includes('%') ? stripLineComment(raw) : raw;
    if (!code) continue;
    if (code.includes('\\begin{document}') && /\\begin\{document\}/.test(code)) break;
    if (!rootHasDocClass && code.includes('\\documentclass') && /\\documentclass(?:\[[^\]]*\])?\{/.test(code)) {
      rootHasDocClass = true;
      if (/\\documentclass(?:\[[^\]]*\])?\{(?:ctex)?beamer\}/.test(code)) isBeamer = true;
    }
    if (code.includes('\\newtheorem')) {
      for (const m of code.matchAll(/\\newtheorem\*?\{([a-zA-Z0-9_*]+)\}(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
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

  if (activeFilePath && activeContent.length <= 2_000_000) {
    rootPreambleCache.delete(pKey);
    if (rootPreambleCache.size >= MAX_PREAMBLE_CACHE) {
      const oldest = rootPreambleCache.keys().next().value;
      if (oldest !== undefined) rootPreambleCache.delete(oldest);
    }
    rootPreambleCache.set(pKey, meta);
  }

  return { meta, rootLines };
}

function parseSingleArticleFile(
  filePath: string,
  content: string,
  linesOverride: string[] | null,
  isRoot: boolean,
  rootHasDocClass: boolean,
  customEnvLabels: Record<string, string>,
  envSig: string,
  langKey: 'en' | 'zh',
): CachedParsedFile {
  const cacheKey = `${filePath.toLowerCase()}|${isRoot ? '1' : '0'}`;
  const cached = filePath ? parsedFileCache.get(cacheKey) : undefined;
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

  const lines = linesOverride || content.split('\n');
  const events: ParsedFileEvent[] = [];
  const fileSections: ArticleSection[] = [];
  let literalEnv: string | null = null;
  let localSection: string | null = isRoot ? L('导言', 'Preamble') : null;
  let hasIncludes = false;

  if (isRoot && rootHasDocClass) {
    const preSec: ArticleSection = {
      title: L('导言', 'Preamble'),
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

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const bsIdx = raw.indexOf('\\');
    if (bsIdx === -1) continue;

    if (literalEnv) {
      if (raw.includes(`\\end{${literalEnv}}`)) literalEnv = null;
      continue;
    }

    // Fast skip leading-comment lines without allocating a trimmed copy
    let firstNonWs = 0;
    while (firstNonWs < raw.length && (raw.charCodeAt(firstNonWs) === 32 || raw.charCodeAt(firstNonWs) === 9)) firstNonWs++;
    if (raw.charCodeAt(firstNonWs) === 37) continue; // '%'

    const code = raw.includes('%') ? stripLineComment(raw) : raw;
    const codeBsIdx = code.indexOf('\\');
    if (codeBsIdx === -1) continue;

    const hasBegin = code.includes('\\begin{');
    if (hasBegin) {
      const litM = LITERAL_BEGIN_RE.exec(code);
      if (litM) {
        if (!code.includes(`\\end{${litM[1]}}`)) literalEnv = litM[1];
        continue;
      }
      if (code.includes('\\begin{abstract}')) {
        let endLn = i + 1;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].includes('\\end{abstract}')) { endLn = j + 1; break; }
        }
        events.push({
          kind: 'section',
          section: {
            title: L('摘要', 'Abstract'),
            level: 1,
            filePath,
            line: i + 1,
            endLine: endLn,
            isAbstract: true,
            isExternal: !isRoot,
          },
        });
        continue;
      }
      const bm = BEGIN_ENV_RE.exec(code);
      if (bm && bm[1] in customEnvLabels) {
        const env = bm[1];
        const endTok = `\\end{${env}}`;
        let endLn = i + 1;
        let label = '';
        const limit = Math.min(lines.length, i + 260);
        for (let j = i; j < limit; j++) {
          const lineJ = lines[j];
          if (!label && lineJ.includes('\\label{')) {
            const lm = /\\label\{([^}]+)\}/.exec(lineJ.includes('%') ? stripLineComment(lineJ) : lineJ);
            if (lm) label = lm[1];
          }
          if (j > i && lineJ.includes(endTok)) { endLn = j + 1; break; }
        }
        events.push({
          kind: 'theorem',
          inheritSection: localSection === null,
          theorem: {
            id: `${filePath}:${i + 1}:${env}:${label}`,
            env,
            displayKind: customEnvLabels[env],
            title: (bm[2] || '').trim(),
            label,
            filePath,
            startLine: i + 1,
            endLine: endLn,
            sectionTitle: localSection ?? L('导言', 'Preamble'),
            sourceExcerpt: lines.slice(i, Math.min(endLn, i + 40)).join('\n'),
          },
        });
        continue;
      }
    }

    // Fast pre-filter for sectioning and include commands
    const chAfterBs = code.charCodeAt(codeBsIdx + 1);
    if (chAfterBs === 115 || chAfterBs === 99 || chAfterBs === 112) { // 's', 'c', 'p'
      const sm = SEC_RE.exec(code);
      if (sm) {
        const level: 1 | 2 | 3 = sm[1] === 'part' || sm[1] === 'chapter' || sm[1] === 'section' ? 1 : sm[1] === 'subsection' ? 2 : 3;
        const title = sm[3].replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim() || L('(无标题)', '(Untitled)');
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
        continue;
      }
    }

    if (chAfterBs === 105 || chAfterBs === 115) { // 'i' (\input/\include) or 's' (\subfile)
      const im = INPUT_RE.exec(code);
      if (im && !im[2].includes('\\')) {
        hasIncludes = true;
        events.push({ kind: 'include', rawTarget: im[2] });
      }
    }
  }

  for (let k = 0; k < fileSections.length; k++) {
    fileSections[k].endLine = k + 1 < fileSections.length
      ? Math.max(fileSections[k].line, fileSections[k + 1].line - 1)
      : lines.length;
  }

  const entry: CachedParsedFile = {
    content,
    envSig,
    langKey,
    isRoot,
    rootHasDocClass,
    hasIncludes,
    events,
  };

  if (filePath && content.length <= 2_000_000) {
    parsedFileCache.delete(cacheKey);
    if (parsedFileCache.size >= MAX_PARSED_FILE_CACHE) {
      const oldestKey = parsedFileCache.keys().next().value;
      if (oldestKey !== undefined) parsedFileCache.delete(oldestKey);
    }
    parsedFileCache.set(cacheKey, entry);
  }

  return entry;
}

function storeNativeCachedFile(key: string, mtimeMs: number, size: number, content: string): void {
  if (content.length > MAX_NATIVE_CONTENT_BYTES) return;
  nativeFileContentCache.delete(key);
  let total = content.length;
  for (const v of nativeFileContentCache.values()) total += v.content.length;
  for (const [oldKey, v] of nativeFileContentCache) {
    if (nativeFileContentCache.size < MAX_NATIVE_CONTENT_CACHE && total <= MAX_NATIVE_CONTENT_BYTES) break;
    total -= v.content.length;
    nativeFileContentCache.delete(oldKey);
  }
  nativeFileContentCache.set(key, { mtimeMs, size, content });
}

async function readChildrenBatchNative(paths: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!paths.length) return out;
  const cachedPaths: string[] = [];
  const coldPaths: string[] = [];
  for (const p of paths) {
    if (nativeFileContentCache.has(p.toLowerCase())) cachedPaths.push(p);
    else coldPaths.push(p);
  }

  const needsRead: string[] = [...coldPaths];
  if (cachedPaths.length > 0) {
    const stats = await bridge.invoke<NativeFileStat[]>('file.statMany', { paths: cachedPaths }).catch(() => []);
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
    for (const { p, res } of reads) {
      const k = p.toLowerCase();
      if (res?.content != null) {
        const st = res.stat;
        if (st?.exists) storeNativeCachedFile(k, st.mtimeMs || 0, st.size || 0, res.content);
        out.set(k, res.content);
      } else {
        nativeFileContentCache.delete(k);
        out.set(k, null);
      }
    }
  }

  return out;
}

async function runAnalyzeArticleStructure(
  activeFilePath: string,
  activeContent: string,
  langKey: 'en' | 'zh',
  readFileFn?: (absPath: string) => Promise<string | null>,
): Promise<ArticleStructure> {
  const { meta, rootLines } = extractRootPreambleMeta(activeFilePath, activeContent, langKey);
  const { isBeamer, rootHasDocClass, envSig, customEnvLabels } = meta;

  const sections: ArticleSection[] = [];
  const theorems: ArticleTheoremObj[] = [];
  const visited = new Set<string>();
  const files: string[] = [];
  const baseDir = activeFilePath ? dirOf(activeFilePath) : '';
  const resolvedContents = new Map<string, string | null>();
  const pendingReads = new Map<string, Promise<string | null>>();
  const canReadExternal = Boolean(baseDir && (readFileFn || bridge.isNative));

  const fetchBatch = async (absPaths: string[]): Promise<void> => {
    const missing: string[] = [];
    const seenBatch = new Set<string>();
    for (const p of absPaths) {
      const k = p.toLowerCase();
      if (resolvedContents.has(k) || pendingReads.has(k) || seenBatch.has(k)) continue;
      seenBatch.add(k);
      missing.push(p);
    }
    if (!missing.length) return;

    if (!readFileFn && bridge.isNative) {
      const batch = await readChildrenBatchNative(missing);
      for (const [k, v] of batch) resolvedContents.set(k, v);
      return;
    }

    if (readFileFn) {
      const jobs = missing.map((p) => {
        const k = p.toLowerCase();
        const job = readFileFn(p)
          .catch(() => null)
          .then((content) => {
            resolvedContents.set(k, content);
            pendingReads.delete(k);
            return content;
          });
        pendingReads.set(k, job);
        return job;
      });
      await Promise.all(jobs);
    }
  };

  const emitLeafParsed = (
    filePath: string,
    parsed: CachedParsedFile,
    inheritedSection: string,
  ): string => {
    let currentSection = inheritedSection;
    for (const ev of parsed.events) {
      if (ev.kind === 'section') {
        sections.push({ ...ev.section });
        if (!ev.section.isAbstract) currentSection = ev.section.title;
      } else if (ev.kind === 'theorem') {
        theorems.push(ev.inheritSection ? { ...ev.theorem, sectionTitle: currentSection } : { ...ev.theorem });
      }
    }
    return currentSection;
  };

  const scanFile = async (
    filePath: string,
    content: string,
    isRoot: boolean,
    depth: number,
    inheritedSection: string,
  ): Promise<void> => {
    const key = filePath.toLowerCase();
    if (filePath && visited.has(key)) return;
    if (filePath) { visited.add(key); files.push(filePath); }
    if (depth > 3 || files.length > 32) return;

    const parsed = parseSingleArticleFile(
      filePath,
      content,
      isRoot ? rootLines : null,
      isRoot,
      rootHasDocClass,
      customEnvLabels,
      envSig,
      langKey,
    );

    // Fast synchronous path for leaf chapters (zero extra await/microtask hops)
    if (!parsed.hasIncludes || !canReadExternal || depth >= 3) {
      emitLeafParsed(filePath, parsed, inheritedSection);
      return;
    }

    // Resolve all direct child includes once and prefetch in a single parallel batch
    const resolvedByEvent = new Map<number, string>();
    const toPrefetch: string[] = [];
    for (let i = 0; i < parsed.events.length; i++) {
      const ev = parsed.events[i];
      if (ev.kind !== 'include') continue;
      const child = resolveTexInclude(baseDir, ev.rawTarget);
      if (!child) continue;
      resolvedByEvent.set(i, child);
      if (!visited.has(child.toLowerCase()) && toPrefetch.length < 32) {
        toPrefetch.push(child);
      }
    }
    if (toPrefetch.length > 0) {
      await fetchBatch(toPrefetch);
    }

    let currentSection = inheritedSection;
    for (let i = 0; i < parsed.events.length; i++) {
      const ev = parsed.events[i];
      if (ev.kind === 'section') {
        sections.push({ ...ev.section });
        if (!ev.section.isAbstract) currentSection = ev.section.title;
      } else if (ev.kind === 'theorem') {
        theorems.push(ev.inheritSection ? { ...ev.theorem, sectionTitle: currentSection } : { ...ev.theorem });
      } else if (ev.kind === 'include') {
        const child = resolvedByEvent.get(i);
        if (!child) continue;
        const childKey = child.toLowerCase();
        if (visited.has(childKey) || files.length > 32) continue;
        const pending = pendingReads.get(childKey);
        const childContent = pending ? await pending : (resolvedContents.get(childKey) ?? null);
        if (childContent == null) continue;

        // Parse child synchronously and inline leaf chapters without async frame overhead
        const childParsed = parseSingleArticleFile(
          child,
          childContent,
          null,
          false,
          rootHasDocClass,
          customEnvLabels,
          envSig,
          langKey,
        );
        if (!childParsed.hasIncludes || depth + 1 >= 3) {
          visited.add(childKey);
          files.push(child);
          if (depth + 1 <= 3 && files.length <= 32) {
            currentSection = emitLeafParsed(child, childParsed, currentSection);
          }
        } else {
          await scanFile(child, childContent, false, depth + 1, currentSection);
        }
      }
    }
  };

  await scanFile(activeFilePath, activeContent, true, 0, L('导言', 'Preamble'));
  return {
    isMultiUnitArticle: !isBeamer && sections.filter((s) => !s.isPreamble && !s.isAbstract && s.level === 1).length >= 2,
    isMultiFile: files.length > 1,
    rootPath: activeFilePath,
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
): Promise<ArticleStructure> {
  const langKey: 'en' | 'zh' = isEnUi() ? 'en' : 'zh';
  const inflightKey = activeFilePath ? `${activeFilePath.toLowerCase()}|${langKey}` : '';
  if (inflightKey) {
    const active = inFlightStructureCalls.get(inflightKey);
    if (active && active.content === activeContent && active.readFileFn === readFileFn) {
      return active.promise;
    }
  }
  const promise = runAnalyzeArticleStructure(activeFilePath, activeContent, langKey, readFileFn);
  if (inflightKey) {
    inFlightStructureCalls.set(inflightKey, { content: activeContent, readFileFn, promise });
    void promise.finally(() => {
      const cur = inFlightStructureCalls.get(inflightKey);
      if (cur?.promise === promise) inFlightStructureCalls.delete(inflightKey);
    });
  }
  return promise;
}

export function findTheoremAtLine(structure: ArticleStructure | null, filePath: string, lineNo: number): ArticleTheoremObj | null {
  return structure?.theorems.find((o) => o.filePath.toLowerCase() === filePath.toLowerCase() && lineNo >= o.startLine && lineNo <= o.endLine) || null;
}
