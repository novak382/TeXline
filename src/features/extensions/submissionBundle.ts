import { bridge, AppSettings } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

export interface BundleFileEntry {
  relPath: string;
  srcPath: string;
  kind: 'tex' | 'bib' | 'bbl' | 'style' | 'figure';
}

function maskInlineVerbatimAndUrls(line: string): boolean[] {
  const protectedIdx = new Array<boolean>(line.length).fill(false);
  const verbRe = /\\(?:verb\*?|lstinline(?:\[[^\]]*\])?)([^a-zA-Z\s])/g;
  let m: RegExpExecArray | null;
  while ((m = verbRe.exec(line)) !== null) {
    const delim = m[1];
    const start = m.index + m[0].length;
    const end = line.indexOf(delim, start);
    const stop = end >= 0 ? end + 1 : line.length;
    for (let k = m.index; k < stop; k++) protectedIdx[k] = true;
    verbRe.lastIndex = stop;
  }
  const urlRe = /\\(?:url|href|path)\s*\{/g;
  while ((m = urlRe.exec(line)) !== null) {
    let depth = 1, j = m.index + m[0].length;
    while (j < line.length && depth > 0) {
      if (line[j] === '\\') { j += 2; continue; }
      if (line[j] === '{') depth++;
      else if (line[j] === '}') depth--;
      j++;
    }
    for (let k = m.index; k < j && k < line.length; k++) protectedIdx[k] = true;
  }
  return protectedIdx;
}

export function stripLatexCommentsSafe(source: string): string {
  const lines = source.split('\n');
  const out: string[] = [];
  let inVerb = false;
  for (const line of lines) {
    if (!inVerb && /\\begin\{(verbatim|Verbatim|lstlisting|minted)\}/.test(line)) inVerb = true;
    if (inVerb || /^\s*%\s*!TEX\b/i.test(line)) {
      out.push(line);
    } else {
      const pct = line.indexOf('%');
      if (pct === -1) {
        out.push(line);
      } else {
        const masked = maskInlineVerbatimAndUrls(line);
        let cut = -1;
        for (let i = pct; i < line.length; i++) {
          if (line[i] === '%' && !masked[i]) {
            let bs = 0;
            for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
            if ((bs & 1) === 0) { cut = i; break; }
          }
        }
        if (cut === -1) {
          out.push(line);
        } else {
          const prefix = line.slice(0, cut);
          if (prefix.trim().length === 0) {
            // Pure comment line: omit completely
          } else if (/[ \t]$/.test(prefix)) {
            out.push(prefix.replace(/[ \t]+$/, ''));
          } else {
            // Retain bare '%' when attached to non-whitespace to preserve TeX line-joining semantics
            out.push(prefix + '%');
          }
        }
      }
    }
    if (inVerb && /\\end\{(verbatim|Verbatim|lstlisting|minted)\}/.test(line)) inVerb = false;
  }
  return out.join('\n');
}

function maskVerbatimBlocks(source: string): string {
  return source.replace(/\\begin\{(verbatim|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\{\1\}/g, '');
}

function safeJoinRel(baseDir: string, raw: string, defaultExts: string[]): { rel: string; candidates: string[] } | null {
  const clean = raw.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/');
  if (!clean || clean.includes(':') || clean.startsWith('/')) return null;
  const parts = clean.split('/').filter((s) => s.length > 0 && s !== '.');
  if (!parts.length || parts.some((s) => s === '..')) return null;
  const relBase = parts.join('/');
  const hasExt = /\.[a-zA-Z0-9]{1,8}$/.test(relBase);
  const exts = hasExt ? [''] : defaultExts;
  return { rel: relBase, candidates: exts.map((ext) => `${baseDir}\\${(relBase + ext).replace(/\//g, '\\')}`) };
}

export async function collectSubmissionDependencies(rootPath: string, rootText: string, extraCacheDir?: string): Promise<BundleFileEntry[]> {
  if (!bridge.isNative || !rootPath) return [];
  const docDir = rootPath.replace(/[\\/][^\\/]+$/, '');
  const rootName = rootPath.slice(docDir.length + 1).replace(/\\/g, '/');
  const rootStem = rootName.replace(/\.tex$/i, '');
  const found = new Map<string, BundleFileEntry>();
  const addEntry = (relPath: string, srcPath: string, kind: BundleFileEntry['kind']) => {
    const k = relPath.toLowerCase();
    if (!found.has(k)) found.set(k, { relPath, srcPath, kind });
  };
  addEntry(rootName, rootPath, 'tex');

  const graphicsPaths: string[] = [''];
  const statExists = async (p: string) => Boolean((await bridge.invoke<{ exists: boolean }>('file.stat', { path: p }).catch(() => ({ exists: false })))?.exists);
  const tryPick = async (raw: string, exts: string[], kind: BundleFileEntry['kind'], searchPrefixes = ['']): Promise<BundleFileEntry | null> => {
    for (const pref of searchPrefixes) {
      const combined = pref ? `${pref.replace(/\/+$/, '')}/${raw.replace(/^\.\//, '')}` : raw;
      const spec = safeJoinRel(docDir, combined, exts);
      if (!spec) continue;
      for (const cand of spec.candidates) {
        if (await statExists(cand)) {
          const rel = cand.slice(docDir.length + 1).replace(/\\/g, '/');
          addEntry(rel, cand, kind);
          return found.get(rel.toLowerCase())!;
        }
      }
    }
    return null;
  };

  const scannedTex = new Set<string>([rootPath.toLowerCase()]);
  const scanTex = async (text: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    const clean = stripLatexCommentsSafe(maskVerbatimBlocks(text));
    for (const gp of clean.matchAll(/\\graphicspath\{((?:\{[^}]+\}\s*)+)\}/g)) {
      for (const sm of gp[1].matchAll(/\{([^}]+)\}/g)) {
        const g = sm[1].trim().replace(/\\/g, '/');
        if (g && !graphicsPaths.includes(g)) graphicsPaths.push(g);
      }
    }
    for (const m of clean.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const hit = await tryPick(m[1], ['.tex'], 'tex');
      if (hit && !scannedTex.has(hit.srcPath.toLowerCase())) {
        scannedTex.add(hit.srcPath.toLowerCase());
        const rd = await bridge.invoke<{ content?: string }>('file.read', { path: hit.srcPath }).catch(() => null);
        if (rd?.content) await scanTex(rd.content, depth + 1);
      }
    }
    for (const m of clean.matchAll(/\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      await tryPick(m[1], ['.cls'], 'style');
    }
    for (const m of clean.matchAll(/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      for (const pkg of m[1].split(',')) await tryPick(pkg, ['.sty'], 'style');
    }
    for (const m of clean.matchAll(/\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      for (const bib of m[1].split(',')) await tryPick(bib, ['.bib'], 'bib');
    }
    for (const m of clean.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      await tryPick(m[1], ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'], 'figure', graphicsPaths);
    }
  };
  await scanTex(rootText, 0);

  const privBbl = extraCacheDir ? `${extraCacheDir}\\${rootStem}.bbl` : '';
  const cacheBbl = `${docDir}\\.texline-cache\\${rootStem}.bbl`;
  const localBbl = `${docDir}\\${rootStem}.bbl`;
  if (privBbl && await statExists(privBbl)) addEntry(`${rootStem}.bbl`, privBbl, 'bbl');
  else if (await statExists(cacheBbl)) addEntry(`${rootStem}.bbl`, cacheBbl, 'bbl');
  else if (await statExists(localBbl)) addEntry(`${rootStem}.bbl`, localBbl, 'bbl');

  return Array.from(found.values());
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
    title: en ? 'Submission Clean Bundler' : '投稿干净打包与依赖检查',
    width: 580,
    bodyHtml: `
      <div id="sb-status" style="font-size:12.2px;color:var(--ink-secondary);margin-bottom:8px">${en ? 'Scanning dependencies…' : '正在收集稿件本地依赖…'}</div>
      <div id="sb-list" class="ext-diff-list" style="margin-bottom:10px"></div>
      <label class="toggle-row" style="font-size:12.4px"><span>${en ? 'Strip standalone % comments from exported .tex files' : '导出时移除 .tex 中的常规 % 注释'}</span><input type="checkbox" id="sb-strip" /></label>
      <label class="toggle-row" style="font-size:12.4px;margin-top:6px"><span>${en ? 'Run clean verification compile after export' : '导出后在目标子目录执行一次干净试编译校验'}</span><input type="checkbox" id="sb-verify" checked /></label>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="sb-export" disabled>${en ? 'Export Bundle…' : '选择目录并导出…'}</button>
    `,
  });

  const statusEl = body.querySelector<HTMLElement>('#sb-status')!;
  const listEl = body.querySelector<HTMLElement>('#sb-list')!;
  const stripChk = body.querySelector<HTMLInputElement>('#sb-strip')!;
  const verifyChk = body.querySelector<HTMLInputElement>('#sb-verify')!;
  const exportBtn = footer.querySelector<HTMLButtonElement>('#sb-export')!;

  void collectSubmissionDependencies(opts.rootPath, rootSnapshot, opts.extraCacheDir).then((res) => {
    entries = res;
    statusEl.textContent = en
      ? `Collected ${entries.length} local file(s) required for submission`
      : `已收集 ${entries.length} 个投稿所需本地文件`;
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
