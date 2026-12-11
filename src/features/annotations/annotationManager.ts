import { bridge } from '../../bridge/nativeBridge';
import { escHtml } from '../../ui/dom';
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
  createdAt: string;
}

interface AnnotationStoreFile { nextId: number; annotations: PdfAnnotation[]; draftText: string; }

function hashPath(p: string): string {
  let h = 2166136261;
  for (const ch of p.toLowerCase()) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return `ann_${(h >>> 0).toString(16)}`;
}

const sanitizeAnnotationLatex = (raw: string): string =>
  raw.replace(/\\(?:write18|immediate|openout|openin|input|include|catcode|def|edef|gdef|xdef|let)\b/gi, '\\textbackslash ').trim();

export class PdfAnnotationManager {
  private pdfPath = '';
  private loadGen = 0;
  private fallbackDocDir = '';
  private synctexPdfPath = '';

  public setSyncContext(docDir: string, synctexPdfPath: string): void {
    this.fallbackDocDir = docDir || '';
    this.synctexPdfPath = synctexPdfPath || '';
  }
  private nextId = 1;
  private annotations: PdfAnnotation[] = [];
  private deletedStack: PdfAnnotation[] = [];
  private draftText = '';
  private annotatedPdfPath = '';
  private viewMode: 'original' | 'annotated' = 'original';

  constructor(private onChange: () => void) {}

  public getAnnotations(): PdfAnnotation[] { return [...this.annotations]; }
  public getViewMode(): 'original' | 'annotated' { return this.viewMode; }
  public getAnnotatedPdfPath(): string { return this.annotatedPdfPath; }
  public getDraftText(): string { return this.draftText; }
  public setDraftText(t: string): void { this.draftText = t; this.persist().catch(() => {}); }
  public canUndoDelete(): boolean { return this.deletedStack.length > 0; }
  public setViewMode(mode: 'original' | 'annotated'): void { this.viewMode = mode; this.onChange(); }

  public async loadForPdf(pdfPath: string): Promise<void> {
    const gen = ++this.loadGen;
    const samePdf = Boolean(this.pdfPath && pdfPath && this.pdfPath.toLowerCase() === pdfPath.toLowerCase());
    this.pdfPath = pdfPath; this.annotatedPdfPath = ''; this.viewMode = 'original';
    if (!samePdf) this.deletedStack = [];
    this.closeComposerPopover(false);
    if (!pdfPath || !bridge.isNative) { this.annotations = []; this.nextId = 1; this.draftText = ''; this.onChange(); return; }
    const res = await bridge.invoke<{ exists: boolean; data: AnnotationStoreFile }>('store.readJson', { relPath: `research-annotations/${hashPath(pdfPath)}.json` }).catch(() => null);
    if (gen !== this.loadGen) return;
    if (res?.exists && Array.isArray(res.data?.annotations)) {
      this.annotations = res.data.annotations;
      this.nextId = Math.max(res.data.nextId || 1, ...this.annotations.map((a) => a.id + 1), 1);
      this.draftText = res.data.draftText || '';
    } else { this.annotations = []; this.nextId = 1; this.draftText = ''; }
    this.onChange();
  }

  private async persist(): Promise<void> {
    if (!this.pdfPath || !bridge.isNative) return;
    await bridge.invoke('store.writeJson', {
      relPath: `research-annotations/${hashPath(this.pdfPath)}.json`,
      data: { nextId: this.nextId, annotations: this.annotations, draftText: this.draftText } as AnnotationStoreFile,
    });
  }

  public async addAnnotation(input: { page: number; xPt: number; yPt: number; wPt: number; hPt: number; excerpt: string; comment: string }): Promise<PdfAnnotation | null> {
    const clean = input.comment.trim();
    if (!clean) return null;
    const startGen = this.loadGen, targetPdf = this.pdfPath;
    let sourceFile = '', sourceLine = 0;
    if (targetPdf && bridge.isNative) {
      let inv = await bridge.invoke<{ ok: boolean; file?: string; line?: number }>('synctex.inverse', { pdfPath: targetPdf, page: input.page, x: input.xPt, y: input.yPt, fallbackDocDir: this.fallbackDocDir }).catch(() => ({ ok: false as const }));
      if ((!inv.ok || !inv.line) && this.synctexPdfPath && this.synctexPdfPath.toLowerCase() !== targetPdf.toLowerCase()) {
        inv = await bridge.invoke<{ ok: boolean; file?: string; line?: number }>('synctex.inverse', { pdfPath: this.synctexPdfPath, page: input.page, x: input.xPt, y: input.yPt, fallbackDocDir: this.fallbackDocDir }).catch(() => ({ ok: false as const }));
      }
      if (this.loadGen !== startGen || this.pdfPath !== targetPdf) return null;
      if (inv.ok && inv.line) { sourceFile = inv.file || ''; sourceLine = inv.line; }
    }
    const ann: PdfAnnotation = { id: this.nextId++, ...input, excerpt: input.excerpt || L('[框选区域]', '[Selected Region]'), comment: clean, sourceFile, sourceLine, createdAt: new Date().toISOString() };
    this.annotations.push(ann); this.draftText = ''; this.annotatedPdfPath = '';
    await this.persist(); this.onChange();
    return ann;
  }

  public async updateAnnotation(id: number, newComment: string): Promise<void> {
    const target = this.annotations.find((a) => a.id === id);
    if (!target || !newComment.trim()) return;
    target.comment = newComment.trim(); this.annotatedPdfPath = '';
    await this.persist(); this.onChange();
  }

  public async deleteAnnotation(id: number): Promise<void> {
    const idx = this.annotations.findIndex((a) => a.id === id);
    if (idx < 0) return;
    this.deletedStack.push(this.annotations.splice(idx, 1)[0]);
    this.annotatedPdfPath = '';
    if (!this.annotations.length) this.viewMode = 'original';
    await this.persist(); this.onChange();
  }

  public async undoDelete(): Promise<void> {
    const last = this.deletedStack.pop();
    if (!last) return;
    this.annotations.push(last); this.annotations.sort((a, b) => a.id - b.id);
    this.annotatedPdfPath = '';
    await this.persist(); this.onChange();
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

    const lines = rd.content.split('\n'), byLine = new Map<number, PdfAnnotation[]>();
    const endDocIdx = lines.findIndex((l) => l.includes('\\end{document}'));
    for (const ann of snapAnns) {
      let ln = ann.sourceLine > 0 ? Math.min(lines.length, ann.sourceLine) : Math.max(1, endDocIdx > 0 ? endDocIdx : lines.length - 1);
      while (ln < lines.length && lines[ln - 1].trim() && !lines[ln - 1].includes('\\end{document}')) {
        if (/\\end\{(equation|align|theorem|lemma|proof|figure|table)/.test(lines[ln - 1])) break;
        ln++;
      }
      if (lines[ln - 1]?.includes('\\end{document}')) ln = Math.max(1, ln - 1);
      byLine.set(ln, [...(byLine.get(ln) || []), ann]);
    }

    const preamble = (rd.content.split('\\begin{document}')[0] || '').replace(/(?<!\\)%[^\n]*/g, '');
    const hasCjk = /\\documentclass(?:\[[^\]]*\])?\{ctex|\\setCJKmainfont\b/.test(preamble)
      || Array.from(preamble.matchAll(/\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g))
        .some((m) => m[1].split(',').some((pk) => /^(?:ctex|xeCJK|CJKutf8|CJK)$/.test(pk.trim())));
    const badgePrefix = hasCjk ? '[批注 \\##1]' : '[Note \\##1]';
    const out: string[] = [];
    let injected = false;
    lines.forEach((raw, i) => {
      if (!injected && raw.includes('\\begin{document}')) {
        out.push('\\PassOptionsToPackage{nosetpagesize}{xcolor}', '\\IfFileExists{xcolor.sty}{\\RequirePackage{xcolor}}{}',
          `\\newcommand{\\texlineannbox}[2]{\\par\\medskip\\noindent\\fcolorbox{black!30}{black!3}{\\parbox{\\dimexpr\\linewidth-2\\fboxsep-2\\fboxrule\\relax}{\\small\\textbf{${badgePrefix}} #2}}\\par\\medskip}`);
        injected = true;
      }
      out.push(raw);
      for (const h of byLine.get(i + 1) || []) out.push(`\\texlineannbox{${h.id}}{${sanitizeAnnotationLatex(h.comment)}}`);
    });

    const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
      workDir: primary.replace(/[\\/][^\\/]+$/, ''), texSource: out.join('\n'), engine: engine || 'auto', jobTag: 'annotated_build', baseName: 'annotated_preview',
    });
    if (gen !== this.loadGen) return { ok: false, error: L('文档已切换', 'Document changed') };
    if (res?.ok && res.pdfPath) { this.annotatedPdfPath = res.pdfPath; this.onChange(); return { ok: true, pdfPath: res.pdfPath }; }
    return { ok: false, error: L('批注稿排版失败，请检查批注中的 LaTeX 公式语法', 'Failed to typeset annotated PDF — check LaTeX math syntax in notes') };
  }

  public formatItemizedMarkdown(): string {
    const en = isEnUi();
    const parts = [en ? `# Annotation Summary: ${this.pdfPath.split(/[\\/]/).pop() || 'document.pdf'}` : `# 批注意见汇总：${this.pdfPath.split(/[\\/]/).pop() || 'document.pdf'}`, ''];
    for (const a of this.annotations) {
      parts.push(en
        ? `## Note #${a.id} (${a.sourceLine > 0 ? `Page ${a.page} · Source Line ${a.sourceLine}` : `Page ${a.page}`})`
        : `## 批注 #${a.id}（${a.sourceLine > 0 ? `第 ${a.page} 页 · 源码第 ${a.sourceLine} 行` : `第 ${a.page} 页`}）`);
      if (a.excerpt) parts.push(`> ${a.excerpt.replace(/\n/g, ' ')}`);
      parts.push('', a.comment, '');
    }
    return parts.join('\n');
  }

  public closeComposerPopover(saveDraft = true): void {
    document.querySelectorAll<HTMLElement>('.ann-composer').forEach((el) => {
      if (saveDraft && el.dataset.editing !== '1') {
        const ta = el.querySelector<HTMLTextAreaElement>('#ann-ta');
        if (ta) this.setDraftText(ta.value);
      }
      el.remove();
    });
  }

  public openComposerPopover(opts: { anchorX: number; anchorY: number; page: number; xPt: number; yPt: number; wPt: number; hPt: number; excerpt: string; editing?: PdfAnnotation }): void {
    this.closeComposerPopover(false);
    const box = document.createElement('div');
    box.className = 'popover visible ann-composer';
    box.dataset.editing = opts.editing ? '1' : '0';
    box.style.left = `${Math.max(12, Math.min(opts.anchorX, window.innerWidth - 336))}px`;
    box.style.top = `${Math.max(48, Math.min(opts.anchorY + 8, window.innerHeight - 230))}px`;
    const isEn = document.documentElement.lang === 'en';
    box.innerHTML = `
      <div class="ann-comp-head"><strong>${opts.editing ? (isEn ? `Note #${opts.editing.id}` : `批注 #${opts.editing.id}`) : (isEn ? 'Add Note' : '添加批注')}</strong></div>
      <div class="ann-comp-excerpt">${escHtml(opts.excerpt)}</div>
      <textarea id="ann-ta" class="ann-comp-ta">${escHtml(opts.editing ? opts.editing.comment : this.draftText)}</textarea>
      <div class="ann-comp-foot">
        ${opts.editing ? `<button type="button" class="btn-subtle ann-comp-del" id="ann-del">${isEn ? 'Delete' : '删除'}</button>` : ''}
        <button type="button" class="btn-subtle" id="ann-cancel">${isEn ? 'Close' : '关闭'}</button><button type="button" class="btn-save" id="ann-save">${isEn ? 'Save' : '保存'}</button>
      </div>`;
    box.addEventListener('mousedown', (ev) => ev.stopPropagation());
    (document.getElementById('shell') || document.body).appendChild(box);
    const ta = box.querySelector('#ann-ta') as HTMLTextAreaElement;
    ta.focus();
    const save = async () => {
      const text = ta.value.trim();
      if (text) { if (opts.editing) await this.updateAnnotation(opts.editing.id, text); else await this.addAnnotation({ ...opts, comment: text }); }
      box.remove();
    };
    const cancel = () => { if (!opts.editing) this.setDraftText(ta.value); box.remove(); };
    box.querySelector('#ann-save')!.addEventListener('click', save);
    box.querySelector('#ann-cancel')!.addEventListener('click', cancel);
    box.querySelector('#ann-del')?.addEventListener('click', async () => { if (opts.editing) await this.deleteAnnotation(opts.editing.id); box.remove(); });
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); void save(); }
      if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
    });
  }
}
