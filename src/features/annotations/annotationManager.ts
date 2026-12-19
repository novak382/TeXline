import { bridge } from '../../bridge/nativeBridge';
import { L, isEnUi } from '../../ui/i18n';

export interface PdfAnnotation {
  id: number;
  page: number;
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  excerpt: string;
  comment: string;
  sourceFile: string;
  sourceLine: number;
  anchorText?: string;
  createdAt: string;
}

interface AnnotationStoreFile {
  nextId: number;
  annotations: PdfAnnotation[];
  draftText: string;
}

const MAX_DELETED_STACK = 50;
const MAX_ANCHOR_TEXT_LEN = 240;

const UNSAFE_INJECT_ENVS = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment',
  'filecontents', 'filecontents*', 'alltt',
  'tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'array',
  'equation', 'equation*', 'align', 'align*', 'aligned', 'alignat', 'alignat*',
  'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'cases', 'dcases', 'rcases',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'tikzpicture',
]);

function hashPath(p: string): string {
  let h = 2166136261;
  for (const ch of p.toLowerCase()) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return `ann_${(h >>> 0).toString(16)}`;
}

function normalizePathKey(p: string): string {
  return (p || '').replace(/\\/g, '/').toLowerCase();
}

function stripLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch === 92) { i++; continue; }
    if (ch === 37) return line.slice(0, i);
  }
  return line;
}

function normalizeAnchor(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

function isPlaceholderExcerpt(s: string): boolean {
  const t = (s || '').trim();
  if (!t) return true;
  return t === '[框选区域]' || t === '[Selected Region]'
    || /^\[Page \d+ region\]$/i.test(t)
    || /^\[第 \d+ 页框选区域\]$/.test(t);
}

function tokenizeAnchor(s: string): string[] {
  return normalizeAnchor(s)
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter((tok) => tok.length >= 2);
}

export function sanitizeAnnotationLatex(raw: string): string {
  return String(raw || '')
    .replace(/\0/g, '')
    .replace(/\\(?:begin|end)\{document\}/gi, '\\textbackslash ')
    .replace(
      /\\(?:write18|write|immediate|openout|openin|closeout|closein|read|input|InputIfFileExists|include|includeonly|verbatiminput|lstinputlisting|catcode|def|edef|gdef|xdef|let|futurelet|csname|endcsname|expandafter|directlua|latelua|luaexec|special|ShellEscape|newwrite|newread|newcommand|renewcommand|DeclareRobustCommand|RequirePackage|usepackage|documentclass)\b/gi,
      '\\textbackslash ',
    )
    .trim();
}

export function sanitizeStoredAnnotation(raw: unknown): PdfAnnotation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  const page = Number(r.page);
  const xPt = Number(r.xPt);
  const yPt = Number(r.yPt);
  const wPt = Number(r.wPt);
  const hPt = Number(r.hPt);
  const sourceLine = Number(r.sourceLine ?? 0);
  if (!Number.isFinite(id) || id < 1 || !Number.isFinite(page) || page < 1) return null;
  if (!Number.isFinite(xPt) || !Number.isFinite(yPt) || !Number.isFinite(wPt) || !Number.isFinite(hPt)) return null;
  if (typeof r.comment !== 'string' || !r.comment.trim()) return null;

  const ann: PdfAnnotation = {
    id: Math.floor(id),
    page: Math.floor(page),
    xPt,
    yPt,
    wPt: Math.max(0, wPt),
    hPt: Math.max(0, hPt),
    excerpt: typeof r.excerpt === 'string' ? r.excerpt : '',
    comment: r.comment.trim(),
    sourceFile: typeof r.sourceFile === 'string' ? r.sourceFile : '',
    sourceLine: Number.isFinite(sourceLine) && sourceLine > 0 ? Math.floor(sourceLine) : 0,
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : new Date(0).toISOString(),
  };
  if (typeof r.anchorText === 'string' && r.anchorText.trim()) {
    ann.anchorText = r.anchorText.trim().slice(0, MAX_ANCHOR_TEXT_LEN);
  }
  return ann;
}

/**
 * Remaps a 1-based source line number after an edit replacing `oldLineCount`
 * lines starting at `editStartLine` with `newLineCount` lines.
 */
export function remapAnnotationLine(
  line: number,
  editStartLine: number,
  oldLineCount: number,
  newLineCount: number,
): number {
  if (!Number.isFinite(line) || line <= 0) return 0;
  if (!Number.isFinite(editStartLine) || !Number.isFinite(oldLineCount) || !Number.isFinite(newLineCount)) {
    return Math.floor(line);
  }
  const start = Math.max(1, Math.floor(editStartLine));
  const oldN = Math.max(0, Math.floor(oldLineCount));
  const newN = Math.max(0, Math.floor(newLineCount));

  if (line < start) return line;
  if (oldN === 0) return line + newN;

  const oldEndExclusive = start + oldN;
  if (line >= oldEndExclusive) {
    return Math.max(1, line + (newN - oldN));
  }
  // Line fell inside the replaced range: clamp cleanly inside the replacement span
  if (newN === 0) return Math.max(1, start);
  return Math.min(line, start + newN - 1);
}

function findDocumentBodyBounds(lines: string[]): { minBodyLine: number; searchStartLine: number; maxBodyLine: number; beginDocIdx: number; endDocIdx: number } {
  let beginDocIdx = -1;
  let endDocIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i]);
    if (beginDocIdx === -1 && code.includes('\\begin{document}')) beginDocIdx = i;
    if (code.includes('\\end{document}')) endDocIdx = i;
  }
  const minBodyLine = beginDocIdx >= 0 ? beginDocIdx + 1 : 1;
  const maxBodyLine = endDocIdx > 0 ? Math.max(minBodyLine, endDocIdx) : Math.max(minBodyLine, lines.length);
  const searchStartLine = beginDocIdx >= 0 ? Math.min(maxBodyLine, beginDocIdx + 2) : 1;
  return { minBodyLine, searchStartLine, maxBodyLine, beginDocIdx, endDocIdx };
}

/**
 * Reconciles an annotation's 1-based `sourceLine` against current document lines
 * using `anchorText` (preferred) or non-placeholder `excerpt`, searching outward
 * from the original line number so annotations stay anchored across edits.
 */
export function reconcileAnnotationLine(
  lines: string[],
  ann: Pick<PdfAnnotation, 'sourceLine' | 'excerpt' | 'anchorText'>,
): number {
  if (!lines.length) return 1;
  const { minBodyLine, searchStartLine, maxBodyLine } = findDocumentBodyBounds(lines);
  const clampBody = (n: number) => Math.max(minBodyLine, Math.min(maxBodyLine, n));

  const anchorNeedle = ann.anchorText ? normalizeAnchor(ann.anchorText) : '';
  const excerptNeedle = !isPlaceholderExcerpt(ann.excerpt) ? normalizeAnchor(ann.excerpt) : '';
  const primaryNeedle = anchorNeedle.length >= 3 ? anchorNeedle : (excerptNeedle.length >= 3 ? excerptNeedle : '');

  const hintLine = ann.sourceLine > 0 ? clampBody(ann.sourceLine) : maxBodyLine;
  if (!primaryNeedle) return hintLine;

  const lineMatchesExact = (lineNum: number): boolean => {
    const norm = normalizeAnchor(lines[lineNum - 1] || '');
    if (!norm) return false;
    return norm.includes(primaryNeedle) || (anchorNeedle.length >= 8 && primaryNeedle.includes(norm) && norm.length >= 8);
  };

  if (ann.sourceLine >= searchStartLine && ann.sourceLine <= maxBodyLine && lineMatchesExact(ann.sourceLine)) {
    return ann.sourceLine;
  }

  // Pass 1: outward nearest-distance exact normalized match within document body
  const searchHint = Math.max(searchStartLine, Math.min(maxBodyLine, hintLine));
  const maxDist = Math.max(searchHint - searchStartLine, maxBodyLine - searchHint);
  for (let d = 0; d <= maxDist; d++) {
    const up = searchHint - d;
    if (up >= searchStartLine && lineMatchesExact(up)) return up;
    if (d > 0) {
      const down = searchHint + d;
      if (down <= maxBodyLine && lineMatchesExact(down)) return down;
    }
  }

  // Pass 2: token-overlap fuzzy match for partially edited lines
  const tokens = tokenizeAnchor(primaryNeedle);
  if (tokens.length >= 2) {
    let bestLine = -1;
    let bestScore = 0;
    for (let d = 0; d <= maxDist; d++) {
      const candidates = d === 0 ? [searchHint] : [searchHint - d, searchHint + d];
      for (const ln of candidates) {
        if (ln < searchStartLine || ln > maxBodyLine) continue;
        const norm = normalizeAnchor(lines[ln - 1] || '');
        if (!norm) continue;
        let hits = 0;
        for (const tok of tokens) if (norm.includes(tok)) hits++;
        const ratio = hits / tokens.length;
        if (hits >= 2 && ratio >= 0.6 && ratio > bestScore) {
          bestScore = ratio;
          bestLine = ln;
        }
      }
    }
    if (bestLine > 0) return bestLine;
  }

  return hintLine;
}

function computeUnsafeEnvDepthAfterLines(lines: string[]): number[] {
  const depthAfter = new Array<number>(lines.length).fill(0);
  const stack: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i]);
    if (code.includes('\\begin{') || code.includes('\\end{')) {
      const re = /\\(begin|end)\{([^}]+)\}/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) {
        const env = m[2].trim();
        if (!UNSAFE_INJECT_ENVS.has(env)) continue;
        if (m[1] === 'begin') {
          stack.push(env);
        } else {
          const idx = stack.lastIndexOf(env);
          if (idx >= 0) stack.splice(idx);
        }
      }
    }
    depthAfter[i] = stack.length;
  }
  return depthAfter;
}

export class PdfAnnotationManager {
  private pdfPath = '';
  private loadGen = 0;
  private fallbackDocDir = '';
  private synctexPdfPath = '';
  private nextId = 1;
  private annotations: PdfAnnotation[] = [];
  private deletedStack: PdfAnnotation[] = [];
  private draftText = '';
  private annotatedPdfPath = '';
  private viewMode: 'original' | 'annotated' = 'original';
  private activeComposer: HTMLElement | null = null;
  private composerAbort: AbortController | null = null;

  constructor(private onChange: () => void) {}

  public setSyncContext(docDir: string, synctexPdfPath: string): void {
    this.fallbackDocDir = docDir || '';
    this.synctexPdfPath = synctexPdfPath || '';
  }

  public getAnnotations(): PdfAnnotation[] { return [...this.annotations]; }
  public getViewMode(): 'original' | 'annotated' { return this.viewMode; }
  public getAnnotatedPdfPath(): string { return this.annotatedPdfPath; }
  public getDraftText(): string { return this.draftText; }
  public setDraftText(t: string): void { this.draftText = t; this.persist().catch(() => {}); }
  public canUndoDelete(): boolean { return this.deletedStack.length > 0; }
  public setViewMode(mode: 'original' | 'annotated'): void { this.viewMode = mode; this.onChange(); }

  public dispose(): void {
    this.loadGen++;
    this.closeComposerPopover(false);
    this.pdfPath = '';
    this.fallbackDocDir = '';
    this.synctexPdfPath = '';
    this.annotations = [];
    this.deletedStack = [];
    this.draftText = '';
    this.annotatedPdfPath = '';
    this.viewMode = 'original';
    this.nextId = 1;
  }

  public async loadForPdf(pdfPath: string): Promise<void> {
    const gen = ++this.loadGen;
    const samePdf = Boolean(this.pdfPath && pdfPath && this.pdfPath.toLowerCase() === pdfPath.toLowerCase());
    this.pdfPath = pdfPath;
    this.annotatedPdfPath = '';
    this.viewMode = 'original';
    if (!samePdf || !pdfPath) this.deletedStack = [];
    this.closeComposerPopover(false);
    if (!pdfPath || !bridge.isNative) {
      this.annotations = [];
      this.nextId = 1;
      this.draftText = '';
      this.onChange();
      return;
    }
    const res = await bridge.invoke<{ exists: boolean; data: unknown }>('store.readJson', {
      relPath: `research-annotations/${hashPath(pdfPath)}.json`,
    }).catch(() => null);
    if (gen !== this.loadGen) return;

    const data = res?.exists && res.data && typeof res.data === 'object'
      ? res.data as Partial<AnnotationStoreFile>
      : null;

    if (data && Array.isArray(data.annotations)) {
      const sanitized: PdfAnnotation[] = [];
      let maxId = Number.isFinite(Number(data.nextId)) ? Math.max(1, Math.floor(Number(data.nextId))) : 1;
      for (const raw of data.annotations) {
        const ann = sanitizeStoredAnnotation(raw);
        if (!ann) continue;
        sanitized.push(ann);
        if (ann.id + 1 > maxId) maxId = ann.id + 1;
      }
      this.annotations = sanitized;
      this.nextId = maxId;
      this.draftText = typeof data.draftText === 'string' ? data.draftText : '';
    } else {
      this.annotations = [];
      this.nextId = 1;
      this.draftText = '';
    }
    this.onChange();
  }

  private async persist(): Promise<void> {
    if (!this.pdfPath || !bridge.isNative) return;
    await bridge.invoke('store.writeJson', {
      relPath: `research-annotations/${hashPath(this.pdfPath)}.json`,
      data: { nextId: this.nextId, annotations: this.annotations, draftText: this.draftText } as AnnotationStoreFile,
    });
  }

  public async addAnnotation(input: {
    page: number; xPt: number; yPt: number; wPt: number; hPt: number;
    excerpt: string; comment: string; sourceFile?: string; sourceLine?: number; anchorText?: string;
  }): Promise<PdfAnnotation | null> {
    const clean = input.comment.trim();
    if (!clean) return null;
    const startGen = this.loadGen;
    const targetPdf = this.pdfPath;
    let sourceFile = input.sourceFile || '';
    let sourceLine = input.sourceLine && input.sourceLine > 0 ? Math.floor(input.sourceLine) : 0;
    let anchorText = input.anchorText ? input.anchorText.trim().slice(0, MAX_ANCHOR_TEXT_LEN) : '';

    if (targetPdf && bridge.isNative && !sourceLine) {
      let inv = await bridge.invoke<{ ok: boolean; file?: string; line?: number }>('synctex.inverse', {
        pdfPath: targetPdf, page: input.page, x: input.xPt, y: input.yPt, fallbackDocDir: this.fallbackDocDir,
      }).catch(() => ({ ok: false as const }));
      if ((!inv.ok || !inv.line) && this.synctexPdfPath && this.synctexPdfPath.toLowerCase() !== targetPdf.toLowerCase()) {
        inv = await bridge.invoke<{ ok: boolean; file?: string; line?: number }>('synctex.inverse', {
          pdfPath: this.synctexPdfPath, page: input.page, x: input.xPt, y: input.yPt, fallbackDocDir: this.fallbackDocDir,
        }).catch(() => ({ ok: false as const }));
      }
      if (this.loadGen !== startGen || this.pdfPath !== targetPdf) return null;
      if (inv.ok && inv.line) {
        sourceFile = inv.file || '';
        sourceLine = inv.line;
      }
    }

    if (!anchorText && sourceFile && sourceLine > 0 && bridge.isNative) {
      const rd = await bridge.invoke<{ content: string }>('file.read', { path: sourceFile }).catch(() => null);
      if (this.loadGen !== startGen || this.pdfPath !== targetPdf) return null;
      if (rd?.content) {
        const srcLines = rd.content.split(/\r?\n/);
        const candidate = (srcLines[sourceLine - 1] || '').trim();
        if (candidate) anchorText = candidate.slice(0, MAX_ANCHOR_TEXT_LEN);
      }
    }

    const ann: PdfAnnotation = {
      id: this.nextId++,
      page: input.page,
      xPt: input.xPt,
      yPt: input.yPt,
      wPt: input.wPt,
      hPt: input.hPt,
      excerpt: input.excerpt || L('[框选区域]', '[Selected Region]'),
      comment: clean,
      sourceFile,
      sourceLine,
      ...(anchorText ? { anchorText } : {}),
      createdAt: new Date().toISOString(),
    };
    this.annotations.push(ann);
    this.draftText = '';
    this.annotatedPdfPath = '';
    await this.persist();
    this.onChange();
    return ann;
  }

  public async updateAnnotation(id: number, newComment: string): Promise<void> {
    const target = this.annotations.find((a) => a.id === id);
    if (!target || !newComment.trim()) return;
    target.comment = newComment.trim();
    this.annotatedPdfPath = '';
    await this.persist();
    this.onChange();
  }

  public async deleteAnnotation(id: number): Promise<void> {
    const idx = this.annotations.findIndex((a) => a.id === id);
    if (idx < 0) return;
    this.deletedStack.push(this.annotations.splice(idx, 1)[0]);
    if (this.deletedStack.length > MAX_DELETED_STACK) {
      this.deletedStack.splice(0, this.deletedStack.length - MAX_DELETED_STACK);
    }
    this.annotatedPdfPath = '';
    if (!this.annotations.length) this.viewMode = 'original';
    await this.persist();
    this.onChange();
  }

  public async undoDelete(): Promise<void> {
    const last = this.deletedStack.pop();
    if (!last) return;
    this.annotations.push(last);
    this.annotations.sort((a, b) => a.id - b.id);
    this.annotatedPdfPath = '';
    await this.persist();
    this.onChange();
  }

  /**
   * Shifts anchored `sourceLine` values in response to line insertions/deletions.
   * Returns true if any annotation anchor moved.
   */
  public remapLinesForEdit(sourceFile: string, editStartLine: number, oldLineCount: number, newLineCount: number): boolean {
    if (oldLineCount === newLineCount && oldLineCount === 0) return false;
    const targetKey = normalizePathKey(sourceFile);
    let changed = false;
    for (const ann of this.annotations) {
      if (ann.sourceLine <= 0) continue;
      if (targetKey && ann.sourceFile && normalizePathKey(ann.sourceFile) !== targetKey) continue;
      const next = remapAnnotationLine(ann.sourceLine, editStartLine, oldLineCount, newLineCount);
      if (next !== ann.sourceLine) {
        ann.sourceLine = next;
        changed = true;
      }
    }
    if (changed) {
      this.annotatedPdfPath = '';
      this.persist().catch(() => {});
      this.onChange();
    }
    return changed;
  }

  /**
   * Re-anchors annotations against the latest `.tex` content using stored `anchorText` / `excerpt`.
   * Returns the number of annotations whose line anchor was updated.
   */
  public reanchorAgainstSource(sourceFile: string, content: string): number {
    const lines = content.split(/\r?\n/);
    if (!lines.length) return 0;
    const targetKey = normalizePathKey(sourceFile);
    let moved = 0;
    for (const ann of this.annotations) {
      if (targetKey && ann.sourceFile && normalizePathKey(ann.sourceFile) !== targetKey) continue;
      const resolved = reconcileAnnotationLine(lines, ann);
      if (resolved > 0 && resolved !== ann.sourceLine) {
        ann.sourceLine = resolved;
        const freshAnchor = (lines[resolved - 1] || '').trim().slice(0, MAX_ANCHOR_TEXT_LEN);
        if (freshAnchor && !ann.anchorText) ann.anchorText = freshAnchor;
        moved++;
      }
    }
    if (moved > 0) {
      this.annotatedPdfPath = '';
      this.persist().catch(() => {});
      this.onChange();
    }
    return moved;
  }

  public async buildAnnotatedPdf(engine: string): Promise<{ ok: boolean; pdfPath?: string; error?: string }> {
    const gen = this.loadGen;
    const snapPdfPath = this.pdfPath;
    const snapAnns = this.annotations.map((a) => ({ ...a }));
    if (!snapAnns.length) return { ok: false, error: L('当前没有批注', 'No annotations yet') };
    const primary = snapAnns.find((a) => a.sourceFile)?.sourceFile || snapPdfPath.replace(/\.pdf$/i, '.tex');
    if (!primary) return { ok: false, error: L('无法定位原始 .tex 源码', 'Could not locate original .tex source') };
    const rd = await bridge.invoke<{ content: string }>('file.read', { path: primary }).catch(() => null);
    if (gen !== this.loadGen) return { ok: false, error: L('文档已切换', 'Document changed') };
    if (!rd?.content) return { ok: false, error: L(`无法读取原始源码：${primary}`, `Could not read source file: ${primary}`) };

    const lines = rd.content.split(/\r?\n/);
    const { minBodyLine, maxBodyLine, beginDocIdx } = findDocumentBodyBounds(lines);
    const unsafeDepthAfter = computeUnsafeEnvDepthAfterLines(lines);
    const byLine = new Map<number, PdfAnnotation[]>();

    for (const ann of snapAnns) {
      let ln = reconcileAnnotationLine(lines, ann);
      ln = Math.max(minBodyLine, Math.min(maxBodyLine, ln));

      // Advance past non-empty paragraph lines or unsafe blocks (math/tabular/verbatim)
      while (ln < maxBodyLine) {
        const curText = lines[ln - 1] || '';
        const inUnsafe = unsafeDepthAfter[ln - 1] > 0;
        if (!inUnsafe && !curText.trim()) break;
        if (!inUnsafe && /\\end\{(equation|align|theorem|lemma|proof|figure|table|verbatim|lstlisting|minted|tabular)/.test(stripLineComment(curText))) break;
        ln++;
      }
      // If still inside an unsafe environment, scan forward until depth drops to 0
      while (ln < maxBodyLine && unsafeDepthAfter[ln - 1] > 0) ln++;
      if (stripLineComment(lines[ln - 1] || '').includes('\\end{document}')) {
        ln = Math.max(minBodyLine, ln - 1);
      }
      byLine.set(ln, [...(byLine.get(ln) || []), ann]);
    }

    const preambleRaw = beginDocIdx >= 0 ? lines.slice(0, beginDocIdx).join('\n') : '';
    const preamble = preambleRaw.split('\n').map(stripLineComment).join('\n');
    const hasCjk = /\\documentclass(?:\[[^\]]*\])?\{ctex|\\setCJKmainfont\b/.test(preamble)
      || Array.from(preamble.matchAll(/\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g))
        .some((m) => m[1].split(',').some((pk) => /^(?:ctex|xeCJK|CJKutf8|CJK)$/.test(pk.trim())));
    const badgePrefix = hasCjk ? '[批注 \\##1]' : '[Note \\##1]';

    const out: string[] = [];
    let injected = false;
    lines.forEach((raw, i) => {
      if (!injected && i === beginDocIdx) {
        out.push(
          '\\PassOptionsToPackage{nosetpagesize}{xcolor}',
          '\\IfFileExists{xcolor.sty}{\\RequirePackage{xcolor}}{}',
          `\\newcommand{\\texlineannbox}[2]{\\par\\medskip\\noindent\\fcolorbox{black!30}{black!3}{\\parbox{\\dimexpr\\linewidth-2\\fboxsep-2\\fboxrule\\relax}{\\small\\textbf{${badgePrefix}} #2}}\\par\\medskip}`,
        );
        injected = true;
      }
      out.push(raw);
      for (const h of byLine.get(i + 1) || []) {
        out.push(`\\texlineannbox{${h.id}}{${sanitizeAnnotationLatex(h.comment)}}`);
      }
    });

    const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
      workDir: primary.replace(/[\\/][^\\/]+$/, ''),
      texSource: out.join('\n'),
      engine: engine || 'auto',
      jobTag: 'annotated_build',
      baseName: 'annotated_preview',
    });
    if (gen !== this.loadGen) return { ok: false, error: L('文档已切换', 'Document changed') };
    if (res?.ok && res.pdfPath) {
      this.annotatedPdfPath = res.pdfPath;
      this.onChange();
      return { ok: true, pdfPath: res.pdfPath };
    }
    return { ok: false, error: L('批注稿排版失败，请检查批注中的 LaTeX 公式语法', 'Failed to typeset annotated PDF — check LaTeX math syntax in notes') };
  }

  public formatItemizedMarkdown(): string {
    const en = isEnUi();
    const parts = [
      en
        ? `# Annotation Summary: ${this.pdfPath.split(/[\\/]/).pop() || 'document.pdf'}`
        : `# 批注意见汇总：${this.pdfPath.split(/[\\/]/).pop() || 'document.pdf'}`,
      '',
    ];
    for (const a of this.annotations) {
      parts.push(en
        ? `## Note #${a.id} (${a.sourceLine > 0 ? `Page ${a.page} · Source Line ${a.sourceLine}` : `Page ${a.page}`})`
        : `## 批注 #${a.id}（${a.sourceLine > 0 ? `第 ${a.page} 页 · 源码第 ${a.sourceLine} 行` : `第 ${a.page} 页`}）`);
      if (a.excerpt) parts.push(`> ${a.excerpt.replace(/\r?\n/g, ' ')}`);
      parts.push('', a.comment, '');
    }
    return parts.join('\n');
  }

  public closeComposerPopover(saveDraft = true): void {
    if (this.composerAbort) {
      this.composerAbort.abort();
      this.composerAbort = null;
    }
    const targets = new Set<HTMLElement>();
    if (this.activeComposer) targets.add(this.activeComposer);
    if (typeof document !== 'undefined') {
      document.querySelectorAll<HTMLElement>('.ann-composer').forEach((el) => targets.add(el));
    }
    targets.forEach((el) => {
      if (saveDraft && el.dataset.editing !== '1') {
        const ta = el.querySelector<HTMLTextAreaElement>('#ann-ta');
        if (ta) this.setDraftText(ta.value);
      }
      el.remove();
    });
    this.activeComposer = null;
  }

  public openComposerPopover(opts: {
    anchorX: number; anchorY: number; page: number; xPt: number; yPt: number; wPt: number; hPt: number;
    excerpt: string; editing?: PdfAnnotation;
  }): void {
    if (typeof document === 'undefined') return;
    this.closeComposerPopover(false);

    const ac = new AbortController();
    const { signal } = ac;
    this.composerAbort = ac;

    const box = document.createElement('div');
    box.className = 'popover visible ann-composer';
    box.dataset.editing = opts.editing ? '1' : '0';
    const safeX = Number.isFinite(opts.anchorX) ? opts.anchorX : 12;
    const safeY = Number.isFinite(opts.anchorY) ? opts.anchorY : 48;
    box.style.left = `${Math.max(12, Math.min(safeX, window.innerWidth - 336))}px`;
    box.style.top = `${Math.max(48, Math.min(safeY + 8, window.innerHeight - 230))}px`;

    const isEn = isEnUi();

    const head = document.createElement('div');
    head.className = 'ann-comp-head';
    const title = document.createElement('strong');
    title.textContent = opts.editing
      ? (isEn ? `Note #${opts.editing.id}` : `批注 #${opts.editing.id}`)
      : (isEn ? 'Add Note' : '添加批注');
    head.appendChild(title);

    const excerptEl = document.createElement('div');
    excerptEl.className = 'ann-comp-excerpt';
    excerptEl.textContent = opts.excerpt;

    const ta = document.createElement('textarea');
    ta.id = 'ann-ta';
    ta.className = 'ann-comp-ta';
    ta.value = opts.editing ? opts.editing.comment : this.draftText;

    const foot = document.createElement('div');
    foot.className = 'ann-comp-foot';

    const save = async () => {
      const text = ta.value.trim();
      if (text) {
        if (opts.editing) await this.updateAnnotation(opts.editing.id, text);
        else await this.addAnnotation({ ...opts, comment: text });
      }
      this.closeComposerPopover(false);
    };

    const cancel = () => {
      this.closeComposerPopover(!opts.editing);
    };

    if (opts.editing) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-subtle ann-comp-del';
      delBtn.id = 'ann-del';
      delBtn.textContent = isEn ? 'Delete' : '删除';
      delBtn.addEventListener('click', async () => {
        if (opts.editing) await this.deleteAnnotation(opts.editing.id);
        this.closeComposerPopover(false);
      }, { signal });
      foot.appendChild(delBtn);
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-subtle';
    cancelBtn.id = 'ann-cancel';
    cancelBtn.textContent = isEn ? 'Close' : '关闭';
    cancelBtn.addEventListener('click', cancel, { signal });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn-save';
    saveBtn.id = 'ann-save';
    saveBtn.textContent = isEn ? 'Save' : '保存';
    saveBtn.addEventListener('click', () => { void save(); }, { signal });

    foot.append(cancelBtn, saveBtn);
    box.append(head, excerptEl, ta, foot);

    box.addEventListener('mousedown', (ev) => ev.stopPropagation(), { signal });
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); void save(); }
      if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
    }, { signal });

    this.activeComposer = box;
    (document.getElementById('shell') || document.body).appendChild(box);
    ta.focus();
  }
}
