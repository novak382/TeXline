import { hoverTooltip, Tooltip, EditorView } from '@codemirror/view';
import { Extension } from '@codemirror/state';
import { renderMathToElement } from './mathPreview';
import type { ArticleStructure, ArticleTheoremObj } from '../features/article/articleManager';
import { tr, Lang } from '../ui/i18n';

export interface BibPeekEntry { key: string; title: string; author: string; year: string; venue: string; }
export interface HoverPeekProvider {
  getLang: () => Lang;
  getArticleStruct: () => ArticleStructure | null;
  getBibEntries: () => BibPeekEntry[];
  onJumpToLine: (filePath: string, line: number) => void;
  onPinTheorem: (thm: ArticleTheoremObj) => void;
  requestLspHover?: (line0: number, col0: number) => Promise<string | null>;
}

const REF_RE = /\\(ref|eqref|autoref|cref|Cref|pageref)\{([^}]+)\}/g;
const CITE_RE = /\\(cite|citet|citep|citeauthor|citeyear|citealp|citealt)(?:\[[^\]]*\])*\{([^}]+)\}/g;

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

function findLabelInDoc(docText: string, label: string): { line: number; snippet: string } | null {
  const lines = docText.split('\n'), needle = `\\label{${label}}`;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) return { line: i + 1, snippet: lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 5)).join('\n') };
  }
  return null;
}

export function createHoverPeekExtension(provider: HoverPeekProvider): Extension {
  return hoverTooltip(async (view: EditorView, pos: number): Promise<Tooltip | null> => {
    const line = view.state.doc.lineAt(pos), rel = pos - line.from, text = line.text, lang = provider.getLang();
    let m: RegExpExecArray | null;

    REF_RE.lastIndex = 0;
    while ((m = REF_RE.exec(text)) !== null) {
      if (rel < m.index || rel > m.index + m[0].length) continue;
      const label = m[2].trim();
      const thm = provider.getArticleStruct()?.theorems.find((t) => t.label === label) || null;
      const fallback = thm ? null : findLabelInDoc(view.state.doc.toString(), label);
      return {
        pos: line.from + m.index, end: line.from + m.index + m[0].length, above: true,
        create() {
          const dom = document.createElement('div'); dom.className = 'tl-peek-card';
          const head = document.createElement('div'); head.className = 'tl-peek-head';
          const title = document.createElement('span'); title.className = 'tl-peek-title';
          title.textContent = thm ? `${thm.displayKind}${thm.title ? ` (${thm.title})` : ''}` : fallback ? `\\label{${label}}` : tr(lang, 'peekRefNotFound');
          const actions = document.createElement('div'); actions.className = 'tl-peek-actions';
          const mkBtn = (txt: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'tl-peek-btn'; b.textContent = txt; b.onclick = fn; actions.appendChild(b); };
          if (thm || fallback) mkBtn(tr(lang, 'peekJump'), () => provider.onJumpToLine(thm?.filePath || '', thm ? thm.startLine : fallback!.line));
          if (thm) mkBtn(tr(lang, 'peekPin'), () => provider.onPinTheorem(thm));
          head.append(title, actions);
          const body = document.createElement('div'); body.className = 'tl-peek-body';
          if (thm) {
            const clean = thm.sourceExcerpt.replace(/\\begin\{[^}]+\}(?:\[[^\]]*\])?/, '').replace(/\\end\{[^}]+\}/, '').replace(/\\label\{[^}]*\}/g, '').trim();
            const mathRe = /\\\[([\s\S]*?)\\\]|\$([^$]+)\$/g;
            let last = 0, mm: RegExpExecArray | null;
            while ((mm = mathRe.exec(clean)) !== null) {
              if (mm.index > last) body.appendChild(document.createTextNode(clean.slice(last, mm.index)));
              const sp = document.createElement(mm[1] ? 'div' : 'span');
              if (mm[1]) sp.className = 'tl-peek-math-block';
              renderMathToElement(sp, { tex: (mm[1] || mm[2]).trim(), displayMode: Boolean(mm[1]), from: 0, to: 0 });
              body.appendChild(sp); last = mm.index + mm[0].length;
            }
            if (last < clean.length) body.appendChild(document.createTextNode(clean.slice(last)));
          } else if (fallback) {
            const pre = document.createElement('pre'); pre.className = 'tl-peek-code'; pre.textContent = fallback.snippet.trim(); body.appendChild(pre);
          } else { body.textContent = `\\label{${label}}`; body.style.color = 'var(--ink-muted)'; }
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
