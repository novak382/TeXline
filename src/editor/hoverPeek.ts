import { hoverTooltip, Tooltip, EditorView } from '@codemirror/view';
import { Extension } from '@codemirror/state';
import { renderMathToElement } from './mathPreview';
import type { ArticleStructure, ArticleTheoremObj } from '../features/article/articleManager';
import { tr, Lang } from '../ui/i18n';

export interface BibPeekEntry { key: string; title: string; author: string; year: string; venue: string; }
export interface ResolvedLabelTarget {
  filePath: string;
  line: number;
  kind: 'equation' | 'figure' | 'table' | 'section' | 'label';
  title?: string;
  mathTex?: string;
  rawSnippet: string;
}
export interface HoverPeekProvider {
  getLang: () => Lang;
  isEnabled?: () => boolean;
  getArticleStruct: () => ArticleStructure | null;
  getBibEntries: () => BibPeekEntry[];
  onJumpToLine: (filePath: string, line: number) => void;
  onPinTheorem: (thm: ArticleTheoremObj) => void;
  resolveLabelAcrossProject?: (label: string) => Promise<ResolvedLabelTarget | null>;
  requestLspHover?: (line0: number, col0: number) => Promise<string | null>;
}

const REF_RE = /\\(ref|eqref|autoref|cref|Cref|pageref)\{([^}]+)\}/g;
const CITE_RE = /\\(cite|citet|citep|citeauthor|citeyear|citealp|citealt)(?:\[[^\]]*\])*\{([^}]+)\}/g;
const MATH_ENV_NAMES = 'equation\\*?|align\\*?|gather\\*?|multline\\*?|flalign\\*?|alignat\\*?|eqnarray\\*?';
const MATH_ENV_BLOCK_RE = new RegExp(`\\\\begin\\{(${MATH_ENV_NAMES})\\}([\\s\\S]*?)\\\\end\\{\\1\\}`, 'g');

const extractBibField = (body: string, field: string) => {
  const m = new RegExp(`\\b${field}\\s*=\\s*(\\{([\\s\\S]*?)\\}|"([^"]*)"|([0-9]+))`, 'i').exec(body);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '').replace(/\s+/g, ' ').replace(/[{}]/g, '').trim() : '';
};

export function parseBibPeekEntries(bibTexts: string[]): BibPeekEntry[] {
  const out: BibPeekEntry[] = [], seen = new Set<string>(), entryRe = /@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n\s*@|\s*$)/g;
  for (const text of bibTexts) {
    entryRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = entryRe.exec(text)) !== null) {
      const key = m[1].trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key, title: extractBibField(m[2], 'title'), author: extractBibField(m[2], 'author'), year: extractBibField(m[2], 'year'),
        venue: extractBibField(m[2], 'journal') || extractBibField(m[2], 'booktitle') || extractBibField(m[2], 'publisher'),
      });
    }
  }
  return out;
}

function stripLatexComments(src: string): string {
  return src.split('\n').map((ln) => {
    for (let i = 0; i < ln.length; i++) {
      if (ln[i] === '%') {
        let bs = 0; for (let j = i - 1; j >= 0 && ln[j] === '\\'; j--) bs++;
        if ((bs & 1) === 0) return ln.slice(0, i);
      }
    }
    return ln;
  }).join('\n');
}

export function normalizeEnvToKatex(env: string, inner: string): string {
  let clean = stripLatexComments(inner)
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\(nonumber|notag|tag\*?\{[^}]*\})/g, '')
    .trim();
  if (env.startsWith('alignat')) clean = clean.replace(/^\s*\{[^}]*\}/, '').trim();
  if (env.startsWith('align') || env.startsWith('flalign') || env.startsWith('eqnarray')) return `\\begin{aligned}${clean}\\end{aligned}`;
  if (env.startsWith('gather') || env.startsWith('multline')) return `\\begin{gathered}${clean}\\end{gathered}`;
  return clean;
}

export function resolveLabelInText(docText: string, label: string, filePath = ''): ResolvedLabelTarget | null {
  const needle = `\\label{${label}}`;
  let pos = -1;
  let searchFrom = 0;
  while (searchFrom < docText.length) {
    const idx = docText.indexOf(needle, searchFrom);
    if (idx < 0) break;
    const lineStart = docText.lastIndexOf('\n', idx) + 1;
    const prefix = docText.slice(lineStart, idx);
    let commented = false;
    for (let i = 0; i < prefix.length; i++) {
      if (prefix[i] === '%') {
        let bs = 0; for (let j = i - 1; j >= 0 && prefix[j] === '\\'; j--) bs++;
        if ((bs & 1) === 0) { commented = true; break; }
      }
    }
    if (!commented) { pos = idx; break; }
    searchFrom = idx + needle.length;
  }
  if (pos < 0) return null;

  const line = docText.slice(0, pos).split('\n').length;
  const winStart = Math.max(0, pos - 2800), winEnd = Math.min(docText.length, pos + 2800);
  const slice = docText.slice(winStart, winEnd), rel = pos - winStart;

  // 1. Check enclosing display math environment (\begin{equation/align/gather/...})
  MATH_ENV_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MATH_ENV_BLOCK_RE.exec(slice)) !== null) {
    if (rel >= m.index && rel <= m.index + m[0].length) {
      const mathTex = normalizeEnvToKatex(m[1], m[2]);
      if (mathTex) return { filePath, line, kind: 'equation', mathTex, rawSnippet: m[0].trim() };
    }
  }
  // 2. Check enclosing \[ ... \] or $$ ... $$
  const brRe = /\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g;
  while ((m = brRe.exec(slice)) !== null) {
    if (rel >= m.index && rel <= m.index + m[0].length) {
      const mathTex = stripLatexComments(m[1] ?? m[2] ?? '').replace(/\\label\{[^}]*\}/g, '').trim();
      if (mathTex) return { filePath, line, kind: 'equation', mathTex, rawSnippet: m[0].trim() };
    }
  }

  // 3. Check section / figure / table context
  const lines = docText.split('\n');
  const rawSnippet = lines.slice(Math.max(0, line - 2), Math.min(lines.length, line + 5)).join('\n').trim();
  const near = lines.slice(Math.max(0, line - 3), Math.min(lines.length, line + 2)).join('\n');
  const secM = /\\(chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]+)\}/.exec(near);
  if (secM) return { filePath, line, kind: 'section', title: secM[2].trim(), rawSnippet };
  const capM = /\\caption(?:\[[^\]]*\])?\{([^}]+)\}/.exec(near);
  if (capM) {
    const isTab = /\\begin\{table/.test(lines.slice(Math.max(0, line - 12), line).join('\n'));
    return { filePath, line, kind: isTab ? 'table' : 'figure', title: capM[1].trim(), rawSnippet };
  }
  return { filePath, line, kind: 'label', rawSnippet };
}

function renderMixedTheoremBody(body: HTMLElement, rawExcerpt: string): void {
  const clean = rawExcerpt
    .replace(/\\begin\{[^}]+\}(?:\[[^\]]*\])?/, '')
    .replace(/\\end\{[^}]+\}\s*$/, '')
    .replace(/\\label\{[^}]*\}/g, '')
    .trim();
  const mathRe = new RegExp(`\\\\begin\\{(${MATH_ENV_NAMES})\\}([\\s\\S]*?)\\\\end\\{\\1\\}|\\\\\\[([\\s\\S]*?)\\\\\\]|\\$([^$]+)\\$`, 'g');
  let last = 0, mm: RegExpExecArray | null;
  while ((mm = mathRe.exec(clean)) !== null) {
    if (mm.index > last) body.appendChild(document.createTextNode(clean.slice(last, mm.index)));
    const isDisplay = Boolean(mm[1] || mm[3]);
    const tex = mm[1] ? normalizeEnvToKatex(mm[1], mm[2]) : (mm[3] || mm[4] || '').trim();
    const sp = document.createElement(isDisplay ? 'div' : 'span');
    if (isDisplay) sp.className = 'tl-peek-math-block';
    renderMathToElement(sp, { tex, displayMode: isDisplay, from: 0, to: 0 });
    body.appendChild(sp);
    last = mm.index + mm[0].length;
  }
  if (last < clean.length) body.appendChild(document.createTextNode(clean.slice(last)));
}

function formatLabelHeader(label: string, target: ResolvedLabelTarget | null, thm: ArticleTheoremObj | null, lang: Lang): string {
  if (thm) return `${thm.displayKind}${thm.title ? ` (${thm.title})` : ''}`;
  if (!target) return tr(lang, 'peekRefNotFound');
  const en = lang === 'en';
  if (target.kind === 'equation') return en ? `Equation · ${label}` : `公式 · ${label}`;
  if (target.kind === 'section') return target.title || label;
  if (target.kind === 'figure') return `${en ? 'Figure' : '图'} · ${target.title || label}`;
  if (target.kind === 'table') return `${en ? 'Table' : '表'} · ${target.title || label}`;
  return `\\label{${label}}`;
}

export function pickRefLabelAtColumn(lineText: string, col: number): { label: string; start: number; end: number } | null {
  REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_RE.exec(lineText)) !== null) {
    if (col < m.index || col > m.index + m[0].length) continue;
    const bodyStart = m.index + m[0].lastIndexOf('{') + 1;
    let tokStart = bodyStart;
    for (const part of m[2].split(',')) {
      const tokEnd = tokStart + part.length;
      if (col >= tokStart && col <= tokEnd) {
        const trimmed = part.trim();
        const lead = part.indexOf(trimmed);
        return { label: trimmed, start: tokStart + Math.max(0, lead), end: tokStart + Math.max(0, lead) + trimmed.length };
      }
      tokStart = tokEnd + 1;
    }
    return { label: m[2].split(',')[0].trim(), start: m.index, end: m.index + m[0].length };
  }
  return null;
}

export function createHoverPeekExtension(provider: HoverPeekProvider): Extension {
  return hoverTooltip(async (view: EditorView, pos: number): Promise<Tooltip | null> => {
    if (provider.isEnabled && !provider.isEnabled()) return null;
    const line = view.state.doc.lineAt(pos), rel = pos - line.from, text = line.text, lang = provider.getLang();
    let m: RegExpExecArray | null;

    const refHit = pickRefLabelAtColumn(text, rel);
    if (refHit) {
      const { label } = refHit;
      const thm = provider.getArticleStruct()?.theorems.find((t) => t.label === label) || null;
      let target: ResolvedLabelTarget | null = null;
      if (!thm) {
        target = resolveLabelInText(view.state.doc.toString(), label);
        if (!target && provider.resolveLabelAcrossProject) {
          target = await provider.resolveLabelAcrossProject(label).catch(() => null);
        }
      }
      return {
        pos: line.from + refHit.start, end: line.from + refHit.end, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          const head = document.createElement('div'); head.className = 'tl-peek-head';
          const title = document.createElement('span'); title.className = 'tl-peek-title';
          title.textContent = formatLabelHeader(label, target, thm, lang);
          const actions = document.createElement('div'); actions.className = 'tl-peek-actions';
          const mkBtn = (txt: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'tl-peek-btn'; b.textContent = txt; b.onclick = fn; actions.appendChild(b); };
          if (thm || target) mkBtn(tr(lang, 'peekJump'), () => provider.onJumpToLine(thm?.filePath || target?.filePath || '', thm ? thm.startLine : target!.line));
          if (thm) mkBtn(tr(lang, 'peekPin'), () => provider.onPinTheorem(thm));
          head.append(title, actions);
          const body = document.createElement('div'); body.className = 'tl-peek-body';
          if (thm) {
            renderMixedTheoremBody(body, thm.sourceExcerpt);
          } else if (target?.kind === 'equation' && target.mathTex) {
            body.classList.add('tl-peek-eq-body');
            const eqEl = document.createElement('div'); eqEl.className = 'tl-peek-math-block';
            const ok = renderMathToElement(eqEl, { tex: target.mathTex, displayMode: true, from: 0, to: 0 });
            if (ok) body.appendChild(eqEl);
            else { const pre = document.createElement('pre'); pre.className = 'tl-peek-code'; pre.textContent = target.rawSnippet; body.appendChild(pre); }
          } else if (target) {
            const pre = document.createElement('pre'); pre.className = 'tl-peek-code'; pre.textContent = target.rawSnippet; body.appendChild(pre);
          } else {
            body.textContent = `\\label{${label}}`; body.style.color = 'var(--ink-muted)';
          }
          dom.append(head, body);
          return { dom };
        },
      };
    }

    CITE_RE.lastIndex = 0;
    while ((m = CITE_RE.exec(text)) !== null) {
      if (rel < m.index || rel > m.index + m[0].length) continue;
      const entries = provider.getBibEntries();
      const matched = m[2].split(',').map((k) => k.trim()).filter(Boolean).map((k) =>
        entries.find((e) => e.key.toLowerCase() === k.toLowerCase()) || { key: k, title: '', author: '', year: '', venue: '' }
      );
      return {
        pos: line.from + m.index, end: line.from + m.index + m[0].length, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          for (const ent of matched) {
            const item = document.createElement('div'); item.className = 'tl-peek-cite-item';
            const h = document.createElement('div'); h.className = 'tl-peek-title'; h.textContent = ent.title || ent.key;
            const sub = document.createElement('div'); sub.className = 'tl-peek-meta';
            sub.textContent = [ent.author, ent.year, ent.venue].filter(Boolean).join(' · ') || `@cite{${ent.key}}`;
            item.append(h, sub); dom.appendChild(item);
          }
          return { dom };
        },
      };
    }

    if (provider.requestLspHover) {
      const clean = ((await provider.requestLspHover(line.number - 1, rel)) || '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
      if (clean) return {
        pos, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          const pre = document.createElement('pre'); pre.className = 'tl-peek-code'; pre.textContent = clean.slice(0, 600);
          dom.appendChild(pre); return { dom };
        },
      };
    }
    return null;
  }, { hoverTime: 260 });
}
