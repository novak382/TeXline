import { bridge, AppSettings } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

export interface BundleFileEntry {
  relPath: string;
  srcPath: string;
  kind: 'tex' | 'bib' | 'bbl' | 'style' | 'figure';
}

export type BundleHazardKind =
  | 'absolute-path'
  | 'parent-traversal'
  | 'missing-file'
  | 'missing-bbl'
  | 'shell-escape'
  | 'depth-limit';

export interface BundleHazard {
  kind: BundleHazardKind;
  severity: 'error' | 'warning';
  command: string;
  rawTarget: string;
  sourceRelPath: string;
  detail: string;
}

export interface BundleScanReport {
  entries: BundleFileEntry[];
  hazards: BundleHazard[];
  graphicsPaths: string[];
}

export interface BundleFsAdapter {
  exists: (absPath: string) => Promise<boolean>;
  readText: (absPath: string) => Promise<string | null>;
}

const VERBATIM_ENVS = new Set([
  'verbatim', 'verbatim*',
  'Verbatim', 'Verbatim*',
  'BVerbatim', 'BVerbatim*',
  'LVerbatim', 'LVerbatim*',
  'lstlisting',
  'minted',
  'filecontents', 'filecontents*',
  'luacode', 'luacode*',
]);

const SCAN_SKIP_ENVS = new Set([
  ...VERBATIM_ENVS,
  'comment',
]);

const DEFAULT_GRAPHIC_EXTS = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'];

function skipOptBracketInline(line: string, start: number): number {
  let k = start;
  while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k++;
  if (k >= line.length || line[k] !== '[') return start;
  let depth = 1;
  k++;
  while (k < line.length && depth > 0) {
    if (line[k] === '\\') { k += 2; continue; }
    if (line[k] === '[') depth++;
    else if (line[k] === ']') depth--;
    k++;
  }
  return depth === 0 ? k : start;
}

function findBraceGroupEndInline(line: string, openBrace: number): number {
  let depth = 1;
  let j = openBrace + 1;
  while (j < line.length && depth > 0) {
    if (line[j] === '\\') { j += 2; continue; }
    if (line[j] === '{') depth++;
    else if (line[j] === '}') depth--;
    j++;
  }
  return Math.min(j, line.length);
}

function maskInlineVerbatimAndUrls(line: string): boolean[] {
  const n = line.length;
  const protectedIdx = new Array<boolean>(n).fill(false);
  const mark = (from: number, to: number) => {
    const end = Math.min(to, n);
    for (let k = Math.max(0, from); k < end; k++) protectedIdx[k] = true;
  };

  let i = 0;
  while (i < n) {
    if (line[i] !== '\\') { i++; continue; }
    if (i + 1 < n && line[i + 1] === '\\') { i += 2; continue; }

    // \verb or \verb*
    if (line.startsWith('\\verb', i)) {
      let p = i + 5;
      if (p < n && line[p] === '*') p++;
      if (p < n && !/[A-Za-z]/.test(line[p])) {
        const delim = line[p];
        const end = line.indexOf(delim, p + 1);
        const stop = end >= 0 ? end + 1 : n;
        mark(i, stop);
        i = stop;
        continue;
      }
    }

    // \lstinline[opt]{...} or \lstinline[opt]<delim>...<delim>
    if (line.startsWith('\\lstinline', i) && (i + 10 >= n || !/[A-Za-z@]/.test(line[i + 10]))) {
      let p = skipOptBracketInline(line, i + 10);
      while (p < n && (line[p] === ' ' || line[p] === '\t')) p++;
      if (p < n) {
        let stop = -1;
        if (line[p] === '{') stop = findBraceGroupEndInline(line, p);
        else if (!/[A-Za-z]/.test(line[p])) {
          const end = line.indexOf(line[p], p + 1);
          stop = end >= 0 ? end + 1 : n;
        }
        if (stop > i) { mark(i, stop); i = stop; continue; }
      }
    }

    // \mintinline[opt]{lang}{...} or \mintinline[opt]{lang}<delim>...<delim>
    if (line.startsWith('\\mintinline', i) && (i + 11 >= n || !/[A-Za-z@]/.test(line[i + 11]))) {
      let p = skipOptBracketInline(line, i + 11);
      while (p < n && (line[p] === ' ' || line[p] === '\t')) p++;
      if (p < n && line[p] === '{') {
        p = findBraceGroupEndInline(line, p);
        while (p < n && (line[p] === ' ' || line[p] === '\t')) p++;
        if (p < n) {
          let stop = -1;
          if (line[p] === '{') stop = findBraceGroupEndInline(line, p);
          else if (!/[A-Za-z]/.test(line[p])) {
            const end = line.indexOf(line[p], p + 1);
            stop = end >= 0 ? end + 1 : n;
          }
          if (stop > i) { mark(i, stop); i = stop; continue; }
        }
      }
    }

    // \url / \href (1st arg only) / \path / \nolinkurl
    let matchedUrl = false;
    for (const cmd of ['\\nolinkurl', '\\href', '\\path', '\\url'] as const) {
      if (line.startsWith(cmd, i) && (i + cmd.length >= n || !/[A-Za-z@]/.test(line[i + cmd.length]))) {
        let p = i + cmd.length;
        if (cmd === '\\href') p = skipOptBracketInline(line, p);
        while (p < n && (line[p] === ' ' || line[p] === '\t')) p++;
        if (p < n) {
          let stop = -1;
          if (line[p] === '{') {
            stop = findBraceGroupEndInline(line, p);
          } else if (cmd !== '\\href' && !/[A-Za-z\s]/.test(line[p])) {
            const end = line.indexOf(line[p], p + 1);
            stop = end >= 0 ? end + 1 : n;
          }
          if (stop > i) { mark(i, stop); i = stop; matchedUrl = true; break; }
        }
      }
    }
    if (matchedUrl) continue;

    i++;
  }
  return protectedIdx;
}

function findUnmaskedCommentIndex(line: string, masked: boolean[], from = 0): number {
  const pct = line.indexOf('%', from);
  if (pct === -1) return -1;
  for (let i = pct; i < line.length; i++) {
    if (line[i] === '%' && !masked[i]) {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) return i;
    }
  }
  return -1;
}

function findUnmaskedBeginEnv(
  line: string,
  masked: boolean[],
  limit: number,
  envSet: Set<string>,
): { env: string; index: number; endOfTag: number } | null {
  let pos = 0;
  while (pos < limit) {
    const idx = line.indexOf('\\begin{', pos);
    if (idx < 0 || idx >= limit) return null;
    if (!masked[idx]) {
      let bs = 0;
      for (let j = idx - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) {
        const close = line.indexOf('}', idx + 7);
        if (close > idx + 7 && close < limit) {
          const env = line.slice(idx + 7, close);
          if (envSet.has(env)) return { env, index: idx, endOfTag: close + 1 };
        }
      }
    }
    pos = idx + 7;
  }
  return null;
}

function stripLineAtComment(line: string, cut: number): string | null {
  const prefix = line.slice(0, cut);
  if (prefix.trim().length === 0) {
    // Pure comment line: omit completely so we never synthesize an accidental blank line (\par)
    return null;
  }
  if (/[ \t]$/.test(prefix)) {
    return prefix.replace(/[ \t]+$/, '');
  }
  // Retain bare '%' when attached to non-whitespace to preserve TeX line-continuation semantics
  return prefix + '%';
}

export function stripLatexCommentsSafe(source: string): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  let verbEnv: string | null = null;

  for (const line of lines) {
    if (verbEnv !== null) {
      out.push(line);
      if (line.includes(`\\end{${verbEnv}}`)) verbEnv = null;
      continue;
    }

    if (/^\s*%\s*(?:!TEX|!BIB|auto-ignore|arara:)/i.test(line)) {
      out.push(line);
      continue;
    }

    const hasSpecial = line.includes('%') || line.includes('\\begin{');
    if (!hasSpecial) {
      out.push(line);
      continue;
    }

    const masked = maskInlineVerbatimAndUrls(line);
    const cut = findUnmaskedCommentIndex(line, masked);
    const codeLimit = cut >= 0 ? cut : line.length;
    const verbHit = findUnmaskedBeginEnv(line, masked, codeLimit, VERBATIM_ENVS);

    if (verbHit) {
      const endTag = `\\end{${verbHit.env}}`;
      const endPos = line.indexOf(endTag, verbHit.endOfTag);
      if (endPos < 0) {
        verbEnv = verbHit.env;
        out.push(line);
        continue;
      }
      // Single-line verbatim env: only strip any comment strictly after \end{env}
      const tailCut = findUnmaskedCommentIndex(line, masked, endPos + endTag.length);
      if (tailCut < 0) {
        out.push(line);
      } else {
        const stripped = stripLineAtComment(line, tailCut);
        if (stripped !== null) out.push(stripped);
      }
      continue;
    }

    if (cut < 0) {
      out.push(line);
    } else {
      const stripped = stripLineAtComment(line, cut);
      if (stripped !== null) out.push(stripped);
    }
  }

  return out.join(eol);
}

function stripCommentsAndProtectedBlocksForScan(source: string): string {
  const lines = source.split(/\r?\n/);
  const out: string[] = [];
  let skipEnv: string | null = null;

  for (const line of lines) {
    if (skipEnv !== null) {
      const endTag = `\\end{${skipEnv}}`;
      const endPos = line.indexOf(endTag);
      if (endPos >= 0) {
        const tail = line.slice(endPos + endTag.length);
        skipEnv = null;
        if (tail.trim()) {
          const tMasked = maskInlineVerbatimAndUrls(tail);
          const tCut = findUnmaskedCommentIndex(tail, tMasked);
          const cleanTail = tCut >= 0 ? tail.slice(0, tCut) : tail;
          out.push(cleanTail);
        }
      }
      continue;
    }

    const masked = maskInlineVerbatimAndUrls(line);
    const cut = findUnmaskedCommentIndex(line, masked);
    const codeLimit = cut >= 0 ? cut : line.length;
    const envHit = findUnmaskedBeginEnv(line, masked, codeLimit, SCAN_SKIP_ENVS);

    const buildVisible = (from: number, to: number): string => {
      let s = '';
      for (let k = from; k < to; k++) s += masked[k] ? ' ' : line[k];
      return s;
    };

    if (envHit) {
      const before = buildVisible(0, envHit.index);
      const endTag = `\\end{${envHit.env}}`;
      const endPos = line.indexOf(endTag, envHit.endOfTag);
      if (endPos < 0) {
        skipEnv = envHit.env;
        if (before) out.push(before);
      } else {
        const afterStart = endPos + endTag.length;
        const tailCut = findUnmaskedCommentIndex(line, masked, afterStart);
        const after = buildVisible(afterStart, tailCut >= 0 ? tailCut : line.length);
        out.push(before + ' ' + after);
      }
      continue;
    }

    out.push(buildVisible(0, codeLimit));
  }

  return out.join('\n');
}

function cleanRawTarget(raw: string): string {
  let s = raw.trim();
  while (
    (s.startsWith('{') && s.endsWith('}') && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/\\/g, '/');
}

type PathClassification =
  | { ok: true; relBase: string }
  | { ok: false; kind: 'empty' | 'absolute-path' | 'parent-traversal'; cleaned: string };

function classifyPathTarget(raw: string): PathClassification {
  const clean = cleanRawTarget(raw);
  if (!clean) return { ok: false, kind: 'empty', cleaned: '' };
  if (/^[a-zA-Z]:/.test(clean) || clean.startsWith('//') || clean.startsWith('/') || clean.startsWith('~/')) {
    return { ok: false, kind: 'absolute-path', cleaned: clean };
  }
  const segments = clean.split('/').filter((s) => s.length > 0 && s !== '.');
  if (!segments.length) return { ok: false, kind: 'empty', cleaned: clean };
  if (segments.some((s) => s === '..')) {
    return { ok: false, kind: 'parent-traversal', cleaned: clean };
  }
  return { ok: true, relBase: segments.join('/') };
}

function buildRelCandidates(relBase: string, defaultExts: string[]): string[] {
  const lower = relBase.toLowerCase();
  if (defaultExts.some((ext) => lower.endsWith(ext.toLowerCase()))) {
    return [relBase];
  }
  return [...defaultExts.map((ext) => relBase + ext), relBase];
}

function joinWithSep(baseDir: string, relPosix: string, sep: string): string {
  const cleanBase = baseDir.replace(/[\\/]+$/, '');
  const cleanRel = relPosix.replace(/^\/+/, '').replace(/\//g, sep);
  return cleanBase ? `${cleanBase}${sep}${cleanRel}` : cleanRel;
}

function createNativeFsAdapter(): BundleFsAdapter {
  return {
    exists: async (p: string) =>
      Boolean((await bridge.invoke<{ exists: boolean }>('file.stat', { path: p }).catch(() => ({ exists: false })))?.exists),
    readText: async (p: string) => {
      const rd = await bridge.invoke<{ content?: string }>('file.read', { path: p }).catch(() => null);
      return typeof rd?.content === 'string' ? rd.content : null;
    },
  };
}

export async function analyzeSubmissionBundle(
  rootPath: string,
  rootText: string,
  opts?: { extraCacheDir?: string; fs?: BundleFsAdapter; lang?: Lang },
): Promise<BundleScanReport> {
  const fs = opts?.fs ?? (bridge.isNative ? createNativeFsAdapter() : null);
  const en = (opts?.lang ?? 'zh') === 'en';
  if (!fs || !rootPath) return { entries: [], hazards: [], graphicsPaths: [] };

  const sep = rootPath.includes('\\') && !rootPath.startsWith('/') ? '\\' : '/';
  const lastSep = Math.max(rootPath.lastIndexOf('/'), rootPath.lastIndexOf('\\'));
  const docDir = lastSep >= 0 ? rootPath.slice(0, lastSep) : '';
  const rootName = (lastSep >= 0 ? rootPath.slice(lastSep + 1) : rootPath).replace(/\\/g, '/');
  const rootStem = rootName.replace(/\.tex$/i, '');

  const found = new Map<string, BundleFileEntry>();
  const addEntry = (relPath: string, srcPath: string, kind: BundleFileEntry['kind']) => {
    const k = relPath.toLowerCase();
    if (!found.has(k)) found.set(k, { relPath, srcPath, kind });
  };
  addEntry(rootName, rootPath, 'tex');

  const hazards: BundleHazard[] = [];
  const hazardKeys = new Set<string>();
  const addHazard = (h: BundleHazard) => {
    const key = `${h.kind}|${h.sourceRelPath.toLowerCase()}|${h.rawTarget.toLowerCase()}`;
    if (hazardKeys.has(key)) return;
    hazardKeys.add(key);
    hazards.push(h);
  };

  const graphicsPaths: string[] = [''];
  let graphicExts: string[] = DEFAULT_GRAPHIC_EXTS.slice();
  let usesBib = false;

  const tryPick = async (
    raw: string,
    exts: string[],
    kind: BundleFileEntry['kind'],
    cmdName: string,
    sourceRelPath: string,
    requireLocal: boolean,
    searchPrefixes = [''],
  ): Promise<BundleFileEntry | null> => {
    const cls = classifyPathTarget(raw);
    if (!cls.ok) {
      if (cls.kind === 'absolute-path') {
        addHazard({
          kind: 'absolute-path',
          severity: 'error',
          command: cmdName,
          rawTarget: cls.cleaned,
          sourceRelPath,
          detail: en
            ? `Absolute path in \\${cmdName}: ${cls.cleaned}`
            : `\\${cmdName} 包含绝对路径：${cls.cleaned}`,
        });
      } else if (cls.kind === 'parent-traversal') {
        addHazard({
          kind: 'parent-traversal',
          severity: 'error',
          command: cmdName,
          rawTarget: cls.cleaned,
          sourceRelPath,
          detail: en
            ? `Path escapes project root in \\${cmdName}: ${cls.cleaned}`
            : `\\${cmdName} 引用了项目目录外路径：${cls.cleaned}`,
        });
      }
      return null;
    }

    for (const pref of searchPrefixes) {
      const combined = pref ? `${pref.replace(/\/+$/, '')}/${cls.relBase}` : cls.relBase;
      const combCls = classifyPathTarget(combined);
      if (!combCls.ok) continue;
      for (const relCand of buildRelCandidates(combCls.relBase, exts)) {
        const absCand = joinWithSep(docDir, relCand, sep);
        if (await fs.exists(absCand)) {
          addEntry(relCand, absCand, kind);
          return found.get(relCand.toLowerCase())!;
        }
      }
    }

    if (requireLocal) {
      addHazard({
        kind: 'missing-file',
        severity: 'error',
        command: cmdName,
        rawTarget: cls.relBase,
        sourceRelPath,
        detail: en
          ? `Missing file referenced by \\${cmdName}: ${cls.relBase}`
          : `\\${cmdName} 引用文件不存在：${cls.relBase}`,
      });
    }
    return null;
  };

  const MAX_DEPTH = 8;
  const scannedTex = new Set<string>([rootPath.toLowerCase()]);

  const scanTex = async (text: string, sourceRelPath: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) {
      addHazard({
        kind: 'depth-limit',
        severity: 'warning',
        command: 'input',
        rawTarget: sourceRelPath,
        sourceRelPath,
        detail: en
          ? `Nested \\input depth exceeded limit (${MAX_DEPTH}) at ${sourceRelPath}`
          : `${sourceRelPath} 超出最大嵌套深度 (${MAX_DEPTH})`,
      });
      return;
    }

    const clean = stripCommentsAndProtectedBlocksForScan(text);

    // 1. \DeclareGraphicsExtensions
    for (const ge of clean.matchAll(/\\DeclareGraphicsExtensions\s*\{([^}]+)\}/g)) {
      const declared = ge[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\.[a-zA-Z0-9]+$/.test(s));
      if (declared.length) {
        graphicExts = [...declared, ...DEFAULT_GRAPHIC_EXTS.filter((e) => !declared.includes(e))];
      }
    }

    // 2. \graphicspath{{dir1/}{dir2/}}
    for (const gp of clean.matchAll(/\\graphicspath\s*\{\s*((?:\{[^}]+\}\s*)+)\}/g)) {
      for (const sm of gp[1].matchAll(/\{([^}]+)\}/g)) {
        const cls = classifyPathTarget(sm[1]);
        if (!cls.ok) {
          if (cls.kind === 'absolute-path' || cls.kind === 'parent-traversal') {
            addHazard({
              kind: cls.kind,
              severity: 'error',
              command: 'graphicspath',
              rawTarget: cls.cleaned,
              sourceRelPath,
              detail: cls.kind === 'absolute-path'
                ? (en ? `Absolute directory in \\graphicspath: ${cls.cleaned}` : `\\graphicspath 包含绝对路径：${cls.cleaned}`)
                : (en ? `Parent directory in \\graphicspath: ${cls.cleaned}` : `\\graphicspath 引用了上级目录：${cls.cleaned}`),
            });
          }
          continue;
        }
        if (!graphicsPaths.includes(cls.relBase)) graphicsPaths.push(cls.relBase);
      }
    }

    // 3. \input / \include / \subfile / \InputIfFileExists
    for (const m of clean.matchAll(/\\(input|include|subfile|InputIfFileExists)\s*\{([^}]+)\}/g)) {
      const cmd = m[1];
      const hit = await tryPick(m[2], ['.tex'], 'tex', cmd, sourceRelPath, cmd !== 'InputIfFileExists');
      if (hit && !scannedTex.has(hit.srcPath.toLowerCase())) {
        scannedTex.add(hit.srcPath.toLowerCase());
        const content = await fs.readText(hit.srcPath);
        if (content !== null) await scanTex(content, hit.relPath, depth + 1);
      }
    }

    // 4. \import{dir}{file} / \subimport{dir}{file}
    for (const m of clean.matchAll(/\\(import|subimport)\s*\{([^}]+)\}\s*\{([^}]+)\}/g)) {
      const cmd = m[1];
      const dirPart = cleanRawTarget(m[2]).replace(/\/+$/, '');
      const filePart = cleanRawTarget(m[3]).replace(/^\/+/, '');
      const combined = dirPart ? `${dirPart}/${filePart}` : filePart;
      const hit = await tryPick(combined, ['.tex'], 'tex', cmd, sourceRelPath, true);
      if (hit && !scannedTex.has(hit.srcPath.toLowerCase())) {
        scannedTex.add(hit.srcPath.toLowerCase());
        const content = await fs.readText(hit.srcPath);
        if (content !== null) await scanTex(content, hit.relPath, depth + 1);
      }
    }

    // 5. \documentclass / \usepackage / \RequirePackage / \bibliographystyle
    for (const m of clean.matchAll(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      await tryPick(m[1], ['.cls'], 'style', 'documentclass', sourceRelPath, false);
    }
    for (const m of clean.matchAll(/\\(usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/g)) {
      const cmd = m[1];
      const pkgOpts = (m[2] || '').toLowerCase();
      for (const pkg of m[3].split(',')) {
        const cleanPkg = pkg.trim();
        if (!cleanPkg) continue;
        if (cleanPkg === 'minted' && !pkgOpts.includes('frozencache')) {
          addHazard({
            kind: 'shell-escape',
            severity: 'warning',
            command: cmd,
            rawTarget: 'minted',
            sourceRelPath,
            detail: en
              ? 'Package minted requires --shell-escape unless frozencache is enabled'
              : 'minted 宏包需启用 frozencache 才能在 arXiv 无 shell-escape 编译',
          });
        } else if (cleanPkg === 'svg') {
          addHazard({
            kind: 'shell-escape',
            severity: 'warning',
            command: cmd,
            rawTarget: 'svg',
            sourceRelPath,
            detail: en
              ? 'Package svg typically requires --shell-escape (Inkscape)'
              : 'svg 宏包通常依赖 shell-escape，投稿前建议转为 PDF/EPS',
          });
        }
        await tryPick(cleanPkg, ['.sty'], 'style', cmd, sourceRelPath, false);
      }
    }
    for (const m of clean.matchAll(/\\bibliographystyle\s*\{([^}]+)\}/g)) {
      await tryPick(m[1], ['.bst'], 'style', 'bibliographystyle', sourceRelPath, false);
    }

    // 6. \bibliography / \addbibresource
    for (const m of clean.matchAll(/\\(bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      const cmd = m[1];
      usesBib = true;
      for (const bib of m[2].split(',')) {
        if (!bib.trim()) continue;
        await tryPick(bib, ['.bib'], 'bib', cmd, sourceRelPath, true);
      }
    }

    // 7. \includegraphics[*][...]{file}
    for (const m of clean.matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
      await tryPick(m[1], graphicExts, 'figure', 'includegraphics', sourceRelPath, true, graphicsPaths);
    }

    // 8. \write18 shell-escape hazard
    if (/\\(?:immediate\s*)?\\write18\b|\\write18\b/.test(clean)) {
      addHazard({
        kind: 'shell-escape',
        severity: 'warning',
        command: 'write18',
        rawTarget: '\\write18',
        sourceRelPath,
        detail: en
          ? '\\write18 detected (blocked by arXiv and most journal build servers)'
          : '检测到 \\write18 调用，arXiv 与期刊编译环境通常会拦截',
      });
    }
  };

  await scanTex(rootText, rootName, 0);

  const privBbl = opts?.extraCacheDir ? joinWithSep(opts.extraCacheDir, `${rootStem}.bbl`, sep) : '';
  const cacheBbl = joinWithSep(docDir, `.texline-cache/${rootStem}.bbl`, sep);
  const localBbl = joinWithSep(docDir, `${rootStem}.bbl`, sep);
  let hasBbl = false;
  if (privBbl && await fs.exists(privBbl)) { addEntry(`${rootStem}.bbl`, privBbl, 'bbl'); hasBbl = true; }
  else if (await fs.exists(cacheBbl)) { addEntry(`${rootStem}.bbl`, cacheBbl, 'bbl'); hasBbl = true; }
  else if (await fs.exists(localBbl)) { addEntry(`${rootStem}.bbl`, localBbl, 'bbl'); hasBbl = true; }

  if (usesBib && !hasBbl) {
    addHazard({
      kind: 'missing-bbl',
      severity: 'warning',
      command: 'bibliography',
      rawTarget: `${rootStem}.bbl`,
      sourceRelPath: rootName,
      detail: en
        ? `No compiled ${rootStem}.bbl found (arXiv requires .bbl alongside .tex)`
        : `未找到已编译的 ${rootStem}.bbl，arXiv 投稿通常要求随附 .bbl`,
    });
  }

  return {
    entries: Array.from(found.values()),
    hazards,
    graphicsPaths: graphicsPaths.filter((p) => p.length > 0),
  };
}

export async function collectSubmissionDependencies(
  rootPath: string,
  rootText: string,
  extraCacheDir?: string,
): Promise<BundleFileEntry[]> {
  const report = await analyzeSubmissionBundle(rootPath, rootText, { extraCacheDir });
  return report.entries;
}

export function openSubmissionBundleModal(opts: {
  lang: Lang;
  rootPath: string;
  getRootText: () => string;
  engine: AppSettings['preferredEngine'];
  extraCacheDir?: string;
  onToast: (msg: string) => void;
}): void {
  const en = opts.lang === 'en';
  const rootSnapshot = opts.getRootText();
  let entries: BundleFileEntry[] = [];
  const { body, footer, close } = createModalShell({
    title: en ? 'Submission Clean Bundler' : '投稿打包与依赖检查',
    width: 580,
    bodyHtml: `
      <div id="sb-status" style="font-size:12.2px;color:var(--ink-secondary);margin-bottom:8px">${en ? 'Scanning dependencies…' : '正在收集稿件本地依赖…'}</div>
      <div id="sb-hazards" style="display:none;flex-direction:column;gap:5px;margin-bottom:10px;max-height:130px;overflow-y:auto"></div>
      <div id="sb-list" class="ext-diff-list" style="margin-bottom:10px"></div>
      <label class="toggle-row" style="font-size:12.4px"><span>${en ? 'Strip % comments from exported .tex files' : '导出时移除 .tex 中的常规 % 注释'}</span><input type="checkbox" id="sb-strip" /></label>
      <label class="toggle-row" style="font-size:12.4px;margin-top:6px"><span>${en ? 'Verify clean compile after export' : '导出后执行干净试编译'}</span><input type="checkbox" id="sb-verify" checked /></label>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="sb-export" disabled>${en ? 'Export Bundle…' : '选择目录并导出…'}</button>
    `,
  });

  const statusEl = body.querySelector<HTMLElement>('#sb-status')!;
  const hazardsEl = body.querySelector<HTMLElement>('#sb-hazards')!;
  const listEl = body.querySelector<HTMLElement>('#sb-list')!;
  const stripChk = body.querySelector<HTMLInputElement>('#sb-strip')!;
  const verifyChk = body.querySelector<HTMLInputElement>('#sb-verify')!;
  const exportBtn = footer.querySelector<HTMLButtonElement>('#sb-export')!;

  void analyzeSubmissionBundle(opts.rootPath, rootSnapshot, {
    extraCacheDir: opts.extraCacheDir,
    lang: opts.lang,
  }).then((report) => {
    entries = report.entries;
    const errCount = report.hazards.filter((h) => h.severity === 'error').length;
    const warnCount = report.hazards.length - errCount;
    const hazardSummary = report.hazards.length
      ? (en
        ? ` · ${errCount} error(s), ${warnCount} warning(s)`
        : ` · ${errCount} 项错误，${warnCount} 项提醒`)
      : '';
    statusEl.textContent = (en
      ? `Collected ${entries.length} local file(s) required for submission`
      : `已收集 ${entries.length} 个投稿所需本地文件`) + hazardSummary;

    if (report.hazards.length) {
      hazardsEl.style.display = 'flex';
      hazardsEl.innerHTML = report.hazards.map((h) => `
        <div class="ext-cmd-row" style="padding:5px 9px;background:var(--bg-subtle)">
          <span style="font-size:12px;color:${h.severity === 'error' ? 'var(--accent-danger)' : 'var(--ink-secondary)'}">${escHtml(h.detail)}</span>
          <span style="font-size:11px;color:var(--ink-muted);flex-shrink:0">${escHtml(h.sourceRelPath)}</span>
        </div>
      `).join('');
    }

    listEl.innerHTML = entries.map((e) => `
      <div class="ext-cmd-row" style="padding:5px 9px">
        <span style="font-family:var(--font-mono);font-size:12px">${escHtml(e.relPath)}</span>
        <span style="font-size:11px;color:var(--ink-muted)">${escHtml(e.kind)}</span>
      </div>
    `).join('');
    exportBtn.disabled = entries.length === 0;
  });

  exportBtn.addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path?: string }>('file.pickFolder', { title: en ? 'Select Submission Output Folder' : '选择投稿包导出目录' }).catch(() => null);
    if (!picked?.path) return;
    exportBtn.disabled = true;
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const outDir = `${picked.path.replace(/[\\/]+$/, '')}\\texline-submission-${stamp}`;
    const strip = stripChk.checked;
    statusEl.textContent = en ? 'Exporting clean bundle…' : '正在导出干净投稿包…';
    let copied = 0;
    let exportedRootContent = '';
    for (const e of entries) {
      const dst = `${outDir}\\${e.relPath.replace(/\//g, '\\')}`;
      const isRoot = e.srcPath.toLowerCase() === opts.rootPath.toLowerCase();
      if (isRoot || (e.kind === 'tex' && strip)) {
        let raw = rootSnapshot;
        if (!isRoot) {
          const rd = await bridge.invoke<{ content?: string }>('file.read', { path: e.srcPath }).catch(() => null);
          if (typeof rd?.content !== 'string') {
            statusEl.textContent = en ? `Failed reading ${e.relPath}; export aborted` : `读取 ${e.relPath} 失败，已中止导出`;
            exportBtn.disabled = false;
            return;
          }
          raw = rd.content;
        }
        const outContent = strip ? stripLatexCommentsSafe(raw) : raw;
        if (isRoot) exportedRootContent = outContent;
        const wr = await bridge.invoke<{ ok?: boolean; error?: string }>('file.create', { path: dst, content: outContent }).catch((err) => ({ ok: false, error: String(err) }));
        if (!wr?.ok) {
          statusEl.textContent = en ? `Failed writing ${e.relPath}: ${wr?.error || ''}` : `写入 ${e.relPath} 失败：${wr?.error || ''}`;
          exportBtn.disabled = false;
          return;
        }
        copied++;
      } else {
        const cp = await bridge.invoke<{ ok?: boolean; error?: string }>('file.exportCopy', { srcPath: e.srcPath, dstPath: dst, overwrite: false }).catch((err) => ({ ok: false, error: String(err) }));
        if (!cp?.ok) {
          statusEl.textContent = en ? `Failed copying ${e.relPath}: ${cp?.error || ''}` : `复制 ${e.relPath} 失败：${cp?.error || ''}`;
          exportBtn.disabled = false;
          return;
        }
        copied++;
      }
    }
    if (verifyChk.checked && entries.length) {
      statusEl.textContent = en ? 'Verifying clean compile…' : '正在执行干净试编译校验…';
      const rootEntry = entries[0];
      const rootStem = rootEntry.relPath.split('/').pop()!.replace(/\.tex$/i, '') || 'main';
      const eng = opts.engine === 'auto' ? (/\\usepackage(?:\[[^\]]*\])?\{(?:ctex|xeCJK)|\\documentclass(?:\[[^\]]*\])?\{ctex/.test(exportedRootContent) ? 'xelatex' : 'pdflatex') : opts.engine;
      const vRes = await bridge.invoke<{ ok?: boolean; error?: string }>('tex.compileSnippet', {
        workDir: outDir, texSource: exportedRootContent, engine: eng, jobTag: 'sub-verify', baseName: rootStem,
      }).catch(() => ({ ok: false, error: 'Compile check failed' }));
      if (!vRes?.ok) {
        statusEl.textContent = en ? `Exported ${copied} file(s) to texline-submission-${stamp}, but clean compile reported errors` : `已导出 ${copied} 个文件至 texline-submission-${stamp}，但干净试编译存在报错`;
        exportBtn.disabled = false;
        return;
      }
    }
    opts.onToast(en ? `Submission bundle exported (${copied} files)` : `已导出干净投稿包（${copied} 个文件）`);
    close();
  });
}
