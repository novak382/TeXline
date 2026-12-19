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
const LITERAL_BEGIN_RE = /\\begin\{(verbatim|lstlisting|minted)\}/;
const LITERAL_END_RE = /\\end\{(verbatim|lstlisting|minted)\}/;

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
  events: ParsedFileEvent[];
}

const MAX_PARSED_FILE_CACHE = 96;
const parsedFileCache = new Map<string, CachedParsedFile>();

export function clearArticleParseCache(): void {
  parsedFileCache.clear();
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

function parseSingleArticleFile(
  filePath: string,
  content: string,
  linesOverride: string[] | null,
  isRoot: boolean,
  rootHasDocClass: boolean,
  customEnvLabels: Record<string, string>,
  envSig: string,
  langKey: 'en' | 'zh',
): ParsedFileEvent[] {
  const cacheKey = `${filePath.toLowerCase()}|${isRoot ? '1' : '0'}`;
  const cached = parsedFileCache.get(cacheKey);
  if (
    cached &&
    cached.content === content &&
    cached.envSig === envSig &&
    cached.langKey === langKey &&
    cached.rootHasDocClass === rootHasDocClass
  ) {
    // Refresh LRU recency
    parsedFileCache.delete(cacheKey);
    parsedFileCache.set(cacheKey, cached);
    return cached.events;
  }

  const lines = linesOverride || content.split('\n');
  const events: ParsedFileEvent[] = [];
  const fileSections: ArticleSection[] = [];
  let inVerbatim = false;
  let localSection: string | null = isRoot ? L('导言', 'Preamble') : null;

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
    // Fast skip leading-comment lines without allocating a trimmed copy
    let firstNonWs = 0;
    while (firstNonWs < raw.length && (raw.charCodeAt(firstNonWs) === 32 || raw.charCodeAt(firstNonWs) === 9)) firstNonWs++;
    if (raw.charCodeAt(firstNonWs) === 37) continue; // '%'

    if (inVerbatim) {
      if (raw.includes('\\end{') && LITERAL_END_RE.test(raw)) inVerbatim = false;
      continue;
    }

    const hasBegin = raw.includes('\\begin{');
    if (hasBegin) {
      if (LITERAL_BEGIN_RE.test(raw)) { inVerbatim = true; continue; }
      if (raw.includes('\\begin{abstract}')) {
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
      const bm = BEGIN_ENV_RE.exec(raw);
      if (bm && bm[1] in customEnvLabels) {
        const env = bm[1];
        const endTok = `\\end{${env}}`;
        let endLn = i + 1;
        let label = '';
        const limit = Math.min(lines.length, i + 260);
        for (let j = i; j < limit; j++) {
          const lineJ = lines[j];
          if (!label && lineJ.includes('\\label{')) {
            const lm = /\\label\{([^}]+)\}/.exec(lineJ);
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
    const chAfterBs = raw.charCodeAt(bsIdx + 1);
    if (chAfterBs === 115 || chAfterBs === 99 || chAfterBs === 112) { // 's', 'c', 'p'
      const sm = SEC_RE.exec(raw);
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
      const im = INPUT_RE.exec(raw);
      if (im && !im[2].includes('\\')) {
        events.push({ kind: 'include', rawTarget: im[2] });
      }
    }
  }

  for (let k = 0; k < fileSections.length; k++) {
    fileSections[k].endLine = k + 1 < fileSections.length
      ? Math.max(fileSections[k].line, fileSections[k + 1].line - 1)
      : lines.length;
  }

  if (filePath && content.length <= 2_000_000) {
    parsedFileCache.delete(cacheKey);
    if (parsedFileCache.size >= MAX_PARSED_FILE_CACHE) {
      const oldestKey = parsedFileCache.keys().next().value;
      if (oldestKey !== undefined) parsedFileCache.delete(oldestKey);
    }
    parsedFileCache.set(cacheKey, {
      content,
      envSig,
      langKey,
      isRoot,
      rootHasDocClass,
      events,
    });
  }

  return events;
}

export async function analyzeArticleStructure(
  activeFilePath: string,
  activeContent: string,
  readFileFn?: (absPath: string) => Promise<string | null>,
): Promise<ArticleStructure> {
  const langKey: 'en' | 'zh' = isEnUi() ? 'en' : 'zh';
  const customEnvLabels: Record<string, string> = { ...(langKey === 'en' ? DEFAULT_ENV_LABELS_EN : DEFAULT_ENV_LABELS_ZH) };
  const rootLines = activeContent.split('\n');
  let isBeamer = false;
  let rootHasDocClass = false;
  const customEnvPairs: string[] = [];

  for (let i = 0; i < rootLines.length; i++) {
    const raw = rootLines[i];
    if (raw.indexOf('\\') === -1) continue;
    const code = stripLineComment(raw);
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

  const envSig = customEnvPairs.join('|');
  const sections: ArticleSection[] = [];
  const theorems: ArticleTheoremObj[] = [];
  const visited = new Set<string>();
  const files: string[] = [];
  const baseDir = activeFilePath ? dirOf(activeFilePath) : '';
  const prefetchedReads = new Map<string, Promise<string | null>>();
  const canReadExternal = Boolean(baseDir && (readFileFn || bridge.isNative));

  const readOnce = (absPath: string): Promise<string | null> => {
    const key = absPath.toLowerCase();
    const existing = prefetchedReads.get(key);
    if (existing) return existing;
    const job = readFileFn
      ? readFileFn(absPath).catch(() => null)
      : bridge.invoke<{ path: string; content: string }>('file.read', { path: absPath })
          .then((r) => r?.content ?? null)
          .catch(() => null);
    prefetchedReads.set(key, job);
    return job;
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

    const events = parseSingleArticleFile(
      filePath,
      content,
      isRoot ? rootLines : null,
      isRoot,
      rootHasDocClass,
      customEnvLabels,
      envSig,
      langKey,
    );

    // Prefetch all direct child includes in parallel (eliminating sequential IPC waterfall on multi-chapter books)
    if (canReadExternal && depth < 3) {
      const toFetch: Promise<string | null>[] = [];
      for (const ev of events) {
        if (ev.kind !== 'include') continue;
        const child = resolveTexInclude(baseDir, ev.rawTarget);
        if (child && !visited.has(child.toLowerCase())) {
          toFetch.push(readOnce(child));
        }
      }
      if (toFetch.length > 1) {
        await Promise.all(toFetch);
      }
    }

    let currentSection = inheritedSection;
    for (const ev of events) {
      if (ev.kind === 'section') {
        sections.push({ ...ev.section });
        if (!ev.section.isAbstract) currentSection = ev.section.title;
      } else if (ev.kind === 'theorem') {
        theorems.push(ev.inheritSection ? { ...ev.theorem, sectionTitle: currentSection } : { ...ev.theorem });
      } else if (ev.kind === 'include' && canReadExternal) {
        const child = resolveTexInclude(baseDir, ev.rawTarget);
        if (child && !visited.has(child.toLowerCase()) && files.length <= 32) {
          const childContent = await readOnce(child);
          if (childContent != null) {
            await scanFile(child, childContent, false, depth + 1, currentSection);
          }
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
    customEnvLabels,
  };
}

export function findTheoremAtLine(structure: ArticleStructure | null, filePath: string, lineNo: number): ArticleTheoremObj | null {
  return structure?.theorems.find((o) => o.filePath.toLowerCase() === filePath.toLowerCase() && lineNo >= o.startLine && lineNo <= o.endLine) || null;
}
