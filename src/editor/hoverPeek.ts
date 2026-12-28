import { activateHover, hoverTooltip, Tooltip, EditorView } from '@codemirror/view';
import { Extension } from '@codemirror/state';
import { getDynamicKatexMacrosVersion, loadKatex, renderKatexToStringSync } from './mathPreview';
import {
  GhostLabelEntry, NormalizedGhostLabel, formatGhostLabelText,
  ghostLabelStateField, isUnescapedControlSeq, normalizeAuxLabelMap, stripLatexCommentsAndVerb,
} from './ghostLabels';
import type { ArticleStructure, ArticleTheoremObj } from '../features/article/articleManager';
import type { PaperGraph } from '../features/paperMap/types';
import { displayBibText, visitBibliography } from '../features/collaboration/bibEntry';
import { tr, type Lang, type MessageKey } from '../ui/i18n';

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
  getPath?: () => string;
  getPaperGraph?: (signal: AbortSignal) => Promise<PaperGraph | null>;
  onOpenPaperMap?: (nodeId: string) => void;
  getObjectBuild?: () => { rootPath: string; pdfPath: string } | undefined;
  getArticleStruct: () => ArticleStructure | null;
  getBibEntries: () => BibPeekEntry[];
  onJumpToLine: (filePath: string, line: number, column?: number) => void;
  onPinTheorem: (thm: ArticleTheoremObj) => void;
  resolveLabelAcrossProject?: (label: string) => Promise<ResolvedLabelTarget | null>;
  requestLspHover?: (line0: number, col0: number) => Promise<string | null>;
  getAuxLabel?: (label: string) => GhostLabelEntry | null | undefined;
}

export const HOVER_KATEX_CACHE_MAX = 128;

export class KatexHtmlLruCache {
  private map = new Map<string, string>();
  constructor(readonly maxEntries = HOVER_KATEX_CACHE_MAX) {}
  get size(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  has(key: string): boolean { return this.map.has(key); }
  get(key: string): string | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }
  set(key: string, html: string): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, html);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
}

export const hoverKatexCache = new KatexHtmlLruCache(HOVER_KATEX_CACHE_MAX);

export function buildHoverKatexCacheKey(tex: string, displayMode: boolean, macroVersion = getDynamicKatexMacrosVersion()): string {
  return `${macroVersion}|${displayMode ? 'D' : 'I'}|${tex}`;
}

export function renderHoverMathCached(
  el: HTMLElement,
  tex: string,
  displayMode: boolean,
  options?: {
    cache?: KatexHtmlLruCache;
    macroVersion?: number;
    renderSync?: (src: string, display: boolean) => string | null;
  },
): { ok: boolean; fromCache: boolean } {
  const cache = options?.cache ?? hoverKatexCache;
  const macroVersion = options?.macroVersion ?? getDynamicKatexMacrosVersion();
  const renderSync = options?.renderSync ?? renderKatexToStringSync;
  const key = buildHoverKatexCacheKey(tex, displayMode, macroVersion);

  const hit = cache.get(key);
  if (hit !== undefined) {
    el.innerHTML = hit;
    return { ok: true, fromCache: true };
  }

  const rendered = renderSync(tex, displayMode);
  if (rendered !== null) {
    cache.set(key, rendered);
    el.innerHTML = rendered;
    return { ok: true, fromCache: false };
  }

  el.textContent = tex;
  if (!options?.renderSync) {
    void loadKatex().then(() => {
      const html = renderKatexToStringSync(tex, displayMode);
      if (html === null) return;
      cache.set(buildHoverKatexCacheKey(tex, displayMode, getDynamicKatexMacrosVersion()), html);
      if (el.isConnected) el.innerHTML = html;
    });
  }
  return { ok: true, fromCache: false };
}

const REF_RE = /\\(ref|eqref|autoref|cref|Cref|pageref)\*?\s*\{([^}]+)\}/g;
const CITE_RE = /\\(cite|citet|citep|citeauthor|citeyear|citealp|citealt)(?:\[[^\]]*\])*\{([^}]+)\}/g;
const MATH_ENV_NAMES = 'equation\\*?|align\\*?|gather\\*?|multline\\*?|flalign\\*?|alignat\\*?|eqnarray\\*?';
const MATH_ENV_BLOCK_RE = new RegExp(`\\\\begin\\{(${MATH_ENV_NAMES})\\}([\\s\\S]*?)\\\\end\\{\\1\\}`, 'g');

export function parseBibPeekEntries(bibTexts: string[]): BibPeekEntry[] {
  const out: BibPeekEntry[] = [];
  for (const text of bibTexts) {
    visitBibliography(text, entry => {
      const field = (name: string) => entry.expressions?.has(name) ? '' : entry.fields[name] || '';
      // Preserve braces around institutional names for the compact citation.
      const author = field('author').replace(/\s+/g, ' ').trim();
      out.push({
        key: entry.key, title: displayBibText(field('title')), author,
        year: field('year') || /^\d{4}(?=-|$)/.exec(field('date'))?.[0] || '',
        venue: displayBibText(field('journaltitle') || field('journal') || field('booktitle') || field('publisher')),
      });
    });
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

function sliceLinesAroundPos(docText: string, pos: number, beforeLines: number, afterLines: number): string[] {
  let start = docText.lastIndexOf('\n', pos - 1) + 1;
  for (let i = 0; i < beforeLines && start > 0; i++) {
    start = docText.lastIndexOf('\n', start - 2) + 1;
  }
  let end = docText.indexOf('\n', pos);
  if (end < 0) end = docText.length;
  for (let i = 0; i < afterLines && end < docText.length; i++) {
    const next = docText.indexOf('\n', end + 1);
    end = next < 0 ? docText.length : next;
  }
  return docText.slice(start, end).split('\n');
}

function countLineNumberAt(docText: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos; i++) if (docText.charCodeAt(i) === 10) line++;
  return line;
}

export function resolveLabelInText(docText: string, label: string, filePath = ''): ResolvedLabelTarget | null {
  const needle = `\\label{${label}}`;
  let pos = -1;
  let searchFrom = 0;
  while (searchFrom < docText.length) {
    const idx = docText.indexOf(needle, searchFrom);
    if (idx < 0) break;
    const lineStart = docText.lastIndexOf('\n', idx - 1) + 1;
    const lineEndRaw = docText.indexOf('\n', idx);
    const lineEnd = lineEndRaw < 0 ? docText.length : lineEndRaw;
    const strippedLine = stripLatexCommentsAndVerb(docText.slice(lineStart, lineEnd));
    const relIdx = idx - lineStart;
    if (relIdx + needle.length <= strippedLine.length && strippedLine.slice(relIdx, relIdx + needle.length) === needle) {
      pos = idx;
      break;
    }
    searchFrom = idx + needle.length;
  }
  if (pos < 0) return null;

  const line = countLineNumberAt(docText, pos);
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

  // 3. Check section / figure / table context using O(1) local line window (never split full 50k-line doc).
  const rawSnippet = sliceLinesAroundPos(docText, pos, 1, 5).join('\n').trim();
  const near = sliceLinesAroundPos(docText, pos, 2, 1).join('\n');
  const secM = /\\(chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]+)\}/.exec(near);
  if (secM) return { filePath, line, kind: 'section', title: secM[2].trim(), rawSnippet };
  const capM = /\\caption(?:\[[^\]]*\])?\{([^}]+)\}/.exec(near);
  if (capM) {
    const isTab = /\\begin\{table/.test(sliceLinesAroundPos(docText, pos, 12, 0).join('\n'));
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
    renderHoverMathCached(sp, tex, isDisplay);
    body.appendChild(sp);
    last = mm.index + mm[0].length;
  }
  if (last < clean.length) body.appendChild(document.createTextNode(clean.slice(last)));
}

const FULL_THEOREM_NAME_KEYS: Record<string, MessageKey> = {
  thm: 'peek.thm',
  theorem: 'peek.thm',
  lem: 'peek.lem',
  lemma: 'peek.lem',
  prop: 'peek.prop',
  proposition: 'peek.prop',
  cor: 'peek.cor',
  corollary: 'peek.cor',
  def: 'peek.def',
  defn: 'peek.def',
  definition: 'peek.def',
  rem: 'peek.rem',
  remark: 'peek.rem',
  ex: 'peek.ex',
  example: 'peek.ex',
  assump: 'peek.assump',
  assumption: 'peek.assump',
  conj: 'peek.conj',
  conjecture: 'peek.conj',
  claim: 'peek.claim',
};

const HOVER_PREFIXED_RE = /^(?:Theorem|Lemma|Proposition|Corollary|Definition|Remark|Example|Assumption|Conjecture|Claim|Figure|Table|Thm|Lem|Prop|Cor|Def|Rem|Ex|Fig|Tab|定理|引理|命题|推论|定义|注|例|图|表)\b/i;

export function formatHoverAuxBadge(
  label: string,
  entry: NormalizedGhostLabel | null | undefined,
  lang: Lang,
  thm?: Pick<ArticleTheoremObj, 'displayKind'> | null,
): string {
  if (!entry) return '';
  const num = entry.num.trim();
  if (!num) return '';
  const en = lang === 'en';

  if (entry.kind === 'equation') return num.startsWith('(') && num.endsWith(')') ? num : `(${num})`;
  if (entry.kind === 'section') return num.startsWith('§') ? num : `§${num}`;
  if (entry.kind === 'figure') return HOVER_PREFIXED_RE.test(num) ? num : `${tr(en ? 'en' : 'zh', 'peek.figure')} ${num}`;
  if (entry.kind === 'table') return HOVER_PREFIXED_RE.test(num) ? num : `${tr(en ? 'en' : 'zh', 'peek.table')} ${num}`;
  if (entry.kind === 'theorem') {
    if (HOVER_PREFIXED_RE.test(num)) return num;
    if (thm?.displayKind) return `${thm.displayKind} ${num}`;
    const prefixM = /^([a-zA-Z]+)[\s:._-]/.exec(label.trim());
    const keyTok = prefixM ? prefixM[1].toLowerCase() : '';
    const rawTok = entry.rawKind?.replace(/\*$/, '') ?? '';
    const nameKey = FULL_THEOREM_NAME_KEYS[keyTok] || FULL_THEOREM_NAME_KEYS[rawTok];
    if (nameKey) return `${tr(lang, nameKey)} ${num}`;
    return formatGhostLabelText(label, entry);
  }
  return num;
}

function resolveHoverAuxEntry(
  view: EditorView,
  provider: HoverPeekProvider,
  label: string,
): NormalizedGhostLabel | null {
  const fromState = view.state.field(ghostLabelStateField, false)?.labels.get(label);
  if (fromState) return fromState;
  const supplied = provider.getAuxLabel?.(label);
  if (supplied != null) {
    return normalizeAuxLabelMap({ [label]: supplied }).get(label) ?? null;
  }
  return null;
}

function formatLabelHeader(
  label: string,
  target: ResolvedLabelTarget | null,
  thm: ArticleTheoremObj | null,
  lang: Lang,
  hasAuxBadge = false,
): string {
  if (thm) {
    if (hasAuxBadge) return thm.title || label;
    return `${thm.displayKind}${thm.title ? ` (${thm.title})` : ''}`;
  }
  if (!target) return hasAuxBadge ? label : tr(lang, 'peekRefNotFound');
  const en = lang === 'en';
  if (target.kind === 'equation') return hasAuxBadge ? label : (tr(en ? 'en' : 'zh', 'peek.equation', { label }));
  if (target.kind === 'section') return target.title || label;
  if (target.kind === 'figure') return hasAuxBadge ? (target.title || label) : `${tr(en ? 'en' : 'zh', 'peek.figure')} · ${target.title || label}`;
  if (target.kind === 'table') return hasAuxBadge ? (target.title || label) : `${tr(en ? 'en' : 'zh', 'peek.table')} · ${target.title || label}`;
  return `\\label{${label}}`;
}

export function pickRefLabelAtColumn(lineText: string, col: number): { label: string; start: number; end: number } | null {
  REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_RE.exec(lineText)) !== null) {
    if (col < m.index || col > m.index + m[0].length || !isUnescapedControlSeq(lineText, m.index)) continue;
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

const pendingPeeks = new WeakMap<EditorView, AbortController>();

export function cancelObjectRequest(view: EditorView): void {
  pendingPeeks.get(view)?.abort();
  pendingPeeks.delete(view);
}

function hoverBlocked(view: EditorView, provider: HoverPeekProvider): boolean {
  return view.compositionStarted || view.dom.dataset?.editCitation !== undefined || provider.isEnabled?.() === false;
}

async function objectPeek(view: EditorView, provider: HoverPeekProvider, pos: number, text: string,
  lock: (view: EditorView) => boolean, command: () => boolean): Promise<Tooltip | null | undefined> {
  if (!provider.getPaperGraph || !provider.getPath ||
      !/\\(?:[a-z]*(?:cite|ref)[a-z]*|begin|end|footnote(?:text)?|thanks|endnote|marginpar|(?:en|block|text)quote|include(?:graphics|svg)|(?:sub)?caption(?:of)?|label|bibentry|bibitem)\b/i.test(text)) return;
  const path = provider.getPath(), doc = view.state.doc, line = doc.lineAt(pos);
  const request = new AbortController(), { signal } = request;
  pendingPeeks.set(view, request);
  const cancel = () => request.abort();
  const stale = () => signal.aborted || !view.dom.isConnected || doc !== view.state.doc ||
    hoverBlocked(view, provider) || path !== provider.getPath?.();
  try {
    view.dom.addEventListener('mouseleave', cancel, { signal });
    view.scrollDOM.addEventListener('scroll', cancel, { signal });
    window.addEventListener('blur', cancel, { signal });
    const apple = !!(window as Window & { __TEXLINE_PAPER__?: boolean }).__TEXLINE_PAPER__;
    document.addEventListener('keydown', e => { if (!apple || e.key !== 'Meta') cancel(); }, { signal, capture: true });
    const { objectHit, resolveObjectHit } = await import('../features/paperMap/contextHit');
    if (stale()) return null;
    const hit = objectHit(text, pos - line.from);
    if (!hit) return;
    const graph = await provider.getPaperGraph(signal);
    if (stale()) return null;
    if (!graph) return;
    const node = resolveObjectHit(graph, path || graph.rootPath, line.number, hit, apple);
    if (!node) return node;
    const { makeObjectTooltip, peekLinks } = await import('../features/paperMap/context');
    if (stale()) return null;
    // The tip retains the selected object only, never the full graph or source.
    const interaction = apple ? { lock, command, links: peekLinks(graph, node.id, provider.getLang(), true) } : undefined;
    return makeObjectTooltip(line.from + hit.from, line.from + hit.to, node, graph.rootPath, graph.graphicsPaths, provider, pos, interaction);
  } catch {
    if (stale()) return null;
    // Keep the original local label / bibliography / language service fallback.
  } finally {
    request.abort();
    if (pendingPeeks.get(view) === request) pendingPeeks.delete(view);
  }
}

export function createHoverPeekExtension(provider: HoverPeekProvider): Extension {
  let holdingCommand = false, locking = false;
  const command = () => holdingCommand;
  // Reissue the very same tooltip through CodeMirror's public lock API.
  // No duplicate graph request, image decode or detached preview container.
  const lock = (view: EditorView): boolean => {
    const active = view.state.field(hover.active, false)?.[0];
    if (!active) return false;
    locking = true;
    try { activateHover(view, active.pos, 1, { tooltip: hover }); }
    finally { locking = false; }
    return view.state.field(hover.active, false)?.[0] === active;
  };
  const read = async (view: EditorView, pos: number): Promise<Tooltip | null> => {
    cancelObjectRequest(view);
    if (hoverBlocked(view, provider)) return null;
    const doc = view.state.doc, line = doc.lineAt(pos), rel = pos - line.from, lang = provider.getLang();
    const text = stripLatexCommentsAndVerb(line.text);
    if (rel > text.length) return null;
    const peek = await objectPeek(view, provider, pos, text, lock, command);
    if (doc !== view.state.doc || hoverBlocked(view, provider)) return null;
    if (peek !== undefined) return peek;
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
          if (doc !== view.state.doc || hoverBlocked(view, provider)) return null;
        }
      }
      const auxEntry = resolveHoverAuxEntry(view, provider, label);
      const auxBadgeText = formatHoverAuxBadge(label, auxEntry, lang, thm);
      return {
        pos: line.from + refHit.start, end: line.from + refHit.end, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          const head = document.createElement('div'); head.className = 'tl-peek-head';
          const headMain = document.createElement('div'); headMain.className = 'tl-peek-head-main';
          if (auxBadgeText && auxEntry) {
            const badge = document.createElement('span');
            badge.className = 'tl-peek-aux-badge';
            badge.dataset.kind = auxEntry.kind;
            badge.textContent = auxBadgeText;
            headMain.appendChild(badge);
          }
          const title = document.createElement('span'); title.className = 'tl-peek-title';
          title.textContent = formatLabelHeader(label, target, thm, lang, Boolean(auxBadgeText));
          headMain.appendChild(title);
          const actions = document.createElement('div'); actions.className = 'tl-peek-actions';
          const mkBtn = (txt: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'tl-peek-btn'; b.textContent = txt; b.onclick = fn; actions.appendChild(b); };
          if (thm || target) mkBtn(tr(lang, 'peekJump'), () => provider.onJumpToLine(thm?.filePath || target?.filePath || '', thm ? thm.startLine : target!.line));
          if (thm) mkBtn(tr(lang, 'peekPin'), () => provider.onPinTheorem(thm));
          head.append(headMain, actions);
          const body = document.createElement('div'); body.className = 'tl-peek-body';
          if (thm) {
            renderMixedTheoremBody(body, thm.sourceExcerpt);
          } else if (target?.kind === 'equation' && target.mathTex) {
            body.classList.add('tl-peek-eq-body');
            const eqEl = document.createElement('div'); eqEl.className = 'tl-peek-math-block';
            const { ok } = renderHoverMathCached(eqEl, target.mathTex, true);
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
      if (rel < m.index || rel > m.index + m[0].length || !isUnescapedControlSeq(text, m.index)) continue;
      const entries = provider.getBibEntries();
      const keys = m[2].split(',', 128).map(k => k.trim()).filter(Boolean);
      const selected = new Map<string, BibPeekEntry | undefined | null>(keys.map(k => [k, undefined]));
      for (const entry of entries) {
        if (selected.has(entry.key)) selected.set(entry.key, selected.get(entry.key) === undefined ? entry : null);
      }
      const matched = keys.map(key => selected.get(key) ?? { key, title: '', author: '', year: '', venue: '' });
      return {
        pos: line.from + m.index, end: line.from + m.index + m[0].length, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          for (const ent of matched) {
            const item = document.createElement('div'); item.className = 'tl-peek-cite-item';
            const h = document.createElement('div'); h.className = 'tl-peek-title'; h.textContent = ent.title || ent.key;
            const sub = document.createElement('div'); sub.className = 'tl-peek-meta';
            sub.textContent = [displayBibText(ent.author), ent.year, ent.venue].filter(Boolean).join(' · ') || `@cite{${ent.key}}`;
            item.append(h, sub); dom.appendChild(item);
          }
          return { dom };
        },
      };
    }

    if (provider.requestLspHover) {
      const clean = ((await provider.requestLspHover(line.number - 1, rel)) || '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
      if (clean && doc === view.state.doc && !hoverBlocked(view, provider)) return {
        pos, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          const pre = document.createElement('pre'); pre.className = 'tl-peek-code'; pre.textContent = clean.slice(0, 600);
          dom.appendChild(pre); return { dom };
        },
      };
    }
    return null;
  };
  const hover: ReturnType<typeof hoverTooltip> = hoverTooltip((view, pos) => {
    return locking ? view.state.field(hover.active)[0] : read(view, pos);
  }, { hoverTime: 260, hideOnChange: true });
  if (typeof window === 'undefined' || !(window as Window & { __TEXLINE_PAPER__?: boolean }).__TEXLINE_PAPER__) return hover;
  return [hover, EditorView.domEventObservers({
    mousemove(e) { holdingCommand = e.metaKey; },
    keydown(e) { holdingCommand = e.metaKey; },
    keyup(e) { holdingCommand = e.metaKey; },
    blur() { holdingCommand = false; },
  })];
}
