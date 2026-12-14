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

export async function analyzeArticleStructure(
  activeFilePath: string,
  activeContent: string,
  readFileFn?: (absPath: string) => Promise<string | null>,
): Promise<ArticleStructure> {
  const customEnvLabels: Record<string, string> = { ...(isEnUi() ? DEFAULT_ENV_LABELS_EN : DEFAULT_ENV_LABELS_ZH) };
  const rootLines = activeContent.split('\n');
  let isBeamer = false, rootHasDocClass = false;
  for (let i = 0; i < rootLines.length; i++) {
    const raw = rootLines[i];
    if (raw.indexOf('\\') === -1) continue;
    const code = stripLineComment(raw);
    if (!code) continue;
    if (/\\begin\{document\}/.test(code)) break;
    if (!rootHasDocClass && /\\documentclass(?:\[[^\]]*\])?\{/.test(code)) {
      rootHasDocClass = true;
      if (/\\documentclass(?:\[[^\]]*\])?\{(?:ctex)?beamer\}/.test(code)) isBeamer = true;
    }
    if (code.includes('\\newtheorem')) {
      for (const m of code.matchAll(/\\newtheorem\*?\{([a-zA-Z0-9_*]+)\}(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        customEnvLabels[m[1]] = m[2].replace(/\\[a-zA-Z]+\s*/g, '').trim() || m[1];
      }
    }
  }
  const sections: ArticleSection[] = [], theorems: ArticleTheoremObj[] = [], visited = new Set<string>(), files: string[] = [];
  const baseDir = activeFilePath ? dirOf(activeFilePath) : '';

  const scanFile = async (filePath: string, content: string, isRoot: boolean, depth: number): Promise<void> => {
    const key = filePath.toLowerCase();
    if (filePath && visited.has(key)) return;
    if (filePath) { visited.add(key); files.push(filePath); }
    if (depth > 3 || files.length > 32) return;

    const lines = isRoot ? rootLines : content.split('\n');
    let inVerbatim = false, currentSection = L('导言', 'Preamble');
    if (isRoot && rootHasDocClass) {
      sections.push({ title: L('导言', 'Preamble'), level: 1, filePath, line: 1, endLine: lines.length, isPreamble: true, isExternal: false });
    }
    const secRe = /^\s*\\(part|chapter|section|subsection|subsubsection)(\*)?(?:\[[^\]]*\])?\{([^}]*)\}/;
    const inputRe = /^\s*\\(input|include|subfile)\{([^}]+)\}/;
    const beginEnvRe = /^\s*\\begin\{([a-zA-Z0-9_*]+)\}(?:\[([^\]]*)\])?/;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (raw.indexOf('\\') === -1) continue;
      if (raw.trimStart().startsWith('%')) continue;
      if (/\\begin\{(verbatim|lstlisting|minted)\}/.test(raw)) { inVerbatim = true; continue; }
      if (/\\end\{(verbatim|lstlisting|minted)\}/.test(raw)) { inVerbatim = false; continue; }
      if (inVerbatim) continue;

      if (/\\begin\{abstract\}/.test(raw)) {
        let endLn = i + 1;
        for (let j = i + 1; j < lines.length; j++) if (lines[j].includes('\\end{abstract}')) { endLn = j + 1; break; }
        sections.push({ title: L('摘要', 'Abstract'), level: 1, filePath, line: i + 1, endLine: endLn, isAbstract: true, isExternal: !isRoot });
        continue;
      }
      const sm = secRe.exec(raw);
      if (sm) {
        const level: 1 | 2 | 3 = sm[1] === 'part' || sm[1] === 'chapter' || sm[1] === 'section' ? 1 : sm[1] === 'subsection' ? 2 : 3;
        const title = sm[3].replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim() || L('(无标题)', '(Untitled)');
        currentSection = title;
        sections.push({ title, level, filePath, line: i + 1, endLine: lines.length, cmd: sm[1], starred: Boolean(sm[2]), isExternal: !isRoot });
        continue;
      }
      const bm = beginEnvRe.exec(raw);
      if (bm && bm[1] in customEnvLabels) {
        const env = bm[1], endTok = `\\end{${env}}`; let endLn = i + 1, label = '';
        for (let j = i; j < lines.length && j < i + 260; j++) {
          if (!label) { const lm = /\\label\{([^}]+)\}/.exec(lines[j]); if (lm) label = lm[1]; }
          if (j > i && lines[j].includes(endTok)) { endLn = j + 1; break; }
        }
        theorems.push({ id: `${filePath}:${i + 1}:${env}:${label}`, env, displayKind: customEnvLabels[env], title: (bm[2] || '').trim(), label, filePath, startLine: i + 1, endLine: endLn, sectionTitle: currentSection, sourceExcerpt: lines.slice(i, Math.min(endLn, i + 40)).join('\n') });
        continue;
      }
      const im = inputRe.exec(raw);
      if (im && baseDir && (readFileFn || bridge.isNative) && !im[2].includes('\\')) {
        const child = resolveTexInclude(baseDir, im[2]);
        if (child) {
          const childContent = readFileFn
            ? await readFileFn(child).catch(() => null)
            : (await bridge.invoke<{ path: string; content: string }>('file.read', { path: child }).catch(() => null))?.content ?? null;
          if (childContent != null) await scanFile(child, childContent, false, depth + 1);
        }
      }
    }
    const same = sections.filter((s) => s.filePath === filePath && !s.isAbstract);
    for (let k = 0; k < same.length; k++) same[k].endLine = k + 1 < same.length ? Math.max(same[k].line, same[k + 1].line - 1) : lines.length;
  };

  await scanFile(activeFilePath, activeContent, true, 0);
  return {
    isMultiUnitArticle: !isBeamer && sections.filter((s) => !s.isPreamble && !s.isAbstract && s.level === 1).length >= 2,
    isMultiFile: files.length > 1, rootPath: activeFilePath, files, sections, theorems, customEnvLabels,
  };
}

export function findTheoremAtLine(structure: ArticleStructure | null, filePath: string, lineNo: number): ArticleTheoremObj | null {
  return structure?.theorems.find((o) => o.filePath.toLowerCase() === filePath.toLowerCase() && lineNo >= o.startLine && lineNo <= o.endLine) || null;
}
