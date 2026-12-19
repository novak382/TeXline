import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { monoIcon, CoreIconName } from '../ui/icons';
import { tr, Lang } from '../ui/i18n';

export type ContextActionKind = 'tikz' | 'table' | 'figure' | 'formula' | 'theorem' | 'math-toggle';
export interface ActiveContextBlock { kind: ContextActionKind; lineNo: number; from: number; to: number; env: string; }

const ENV_CHECKS: { kind: ContextActionKind; icon: CoreIconName; key: Parameters<typeof tr>[1]; re: RegExp }[] = [
  { kind: 'tikz', icon: 'tikz', key: 'chipTikz', re: /\\begin\{(tikzpicture)\}[\s\S]*?\\end\{\1\}/g },
  { kind: 'table', icon: 'table', key: 'chipTable', re: /\\begin\{(table\*?|tabular\*?|tabularx)\}[\s\S]*?\\end\{\1\}/g },
  { kind: 'figure', icon: 'figure', key: 'chipFigure', re: /\\begin\{(figure\*?)\}[\s\S]*?\\end\{\1\}/g },
  { kind: 'formula', icon: 'sigma', key: 'chipFormula', re: /\\begin\{(pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|dcases|rcases|aligned|align\*?)\}[\s\S]*?\\end\{\1\}/g },
  { kind: 'theorem', icon: 'pin', key: 'chipPin', re: /\\begin\{(theorem|thm|lemma|lem|proposition|prop|corollary|cor|definition|defn|def|proof|pf)\}[\s\S]*?\\end\{\1\}/g },
];

function detectInSlice(slice: string, winStart: number, pos: number, lineOfOffset: (absOffset: number) => number): ActiveContextBlock | null {
  if (!slice.includes('\\begin{')) return null;
  let best: ActiveContextBlock | null = null, bestSpan = Infinity;
  const relPos = pos - winStart;
  for (const { kind, re } of ENV_CHECKS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      const s = m.index, e = s + m[0].length;
      if (relPos >= s && relPos <= e && e - s < bestSpan) {
        bestSpan = e - s;
        best = { kind, lineNo: lineOfOffset(winStart + s), from: winStart + s, to: winStart + e, env: m[1] };
      }
    }
  }
  return best;
}

function countLineAt(text: string, absOffset: number): number {
  let ln = 1;
  const end = Math.min(absOffset, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) ln++;
  return ln;
}

export function detectContextBlockAtCursor(text: string, pos: number): ActiveContextBlock | null {
  const winStart = Math.max(0, pos - 6000), slice = text.slice(winStart, Math.min(text.length, pos + 6000));
  return detectInSlice(slice, winStart, pos, (abs) => countLineAt(text, abs));
}

export function detectContextBlockInDoc(doc: Text, pos: number): ActiveContextBlock | null {
  const winStart = Math.max(0, pos - 6000), winEnd = Math.min(doc.length, pos + 6000);
  const slice = doc.sliceString(winStart, winEnd);
  return detectInSlice(slice, winStart, pos, (abs) => doc.lineAt(Math.max(0, Math.min(abs, doc.length))).number);
}

export class AmbientContextChipController {
  private el: HTMLElement;
  private lastKey = '';
  private current: ActiveContextBlock | null = null;
  private rafId: number | null = null;
  private lastBlockDoc: Text | null = null;
  private lastBlockHead = -1;
  private cachedBlock: ActiveContextBlock | null = null;
  constructor(container: HTMLElement, private getLang: () => Lang, private onAction: (kind: ContextActionKind) => void) {
    this.el = document.createElement('div');
    this.el.className = 'ambient-chip-bar';
    container.appendChild(this.el);
  }
  public hide(): void {
    if (this.rafId !== null) { window.cancelAnimationFrame(this.rafId); this.rafId = null; }
    this.current = null; this.lastKey = ''; this.lastBlockDoc = null; this.cachedBlock = null; this.el.classList.remove('visible');
  }
  public getCurrent(): ActiveContextBlock | null { return this.current; }
  public update(view: EditorView, focusMode: boolean, immediate = false): void {
    if (focusMode) { this.hide(); return; }
    if (immediate) {
      if (this.rafId !== null) { window.cancelAnimationFrame(this.rafId); this.rafId = null; }
      this.runUpdate(view);
      return;
    }
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.runUpdate(view);
    });
  }
  private runUpdate(view: EditorView): void {
    const doc = view.state.doc, head = view.state.selection.main.head, lang = this.getLang();
    if (doc !== this.lastBlockDoc || head !== this.lastBlockHead) {
      this.lastBlockDoc = doc; this.lastBlockHead = head;
      this.cachedBlock = detectContextBlockInDoc(doc, head);
    }
    const hit = this.cachedBlock;
    if (!hit) { this.current = null; this.lastKey = ''; this.el.classList.remove('visible'); return; }
    const coords = view.coordsAtPos(doc.line(Math.max(1, Math.min(hit.lineNo, doc.lines))).from);
    const paneRect = this.el.parentElement?.getBoundingClientRect();
    if (!coords || !paneRect) { this.current = null; this.lastKey = ''; this.el.classList.remove('visible'); return; }
    const topRel = coords.top - paneRect.top;
    if (topRel < 4 || topRel > paneRect.height - 34) { this.current = null; this.lastKey = ''; this.el.classList.remove('visible'); return; }
    const key = `${hit.kind}:${hit.lineNo}:${lang}`;
    this.current = hit;
    if (key !== this.lastKey) {
      this.lastKey = key; this.el.textContent = '';
      const spec = ENV_CHECKS.find((c) => c.kind === hit.kind);
      if (spec) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'ambient-chip-btn';
        const iconWrap = document.createElement('span');
        iconWrap.innerHTML = monoIcon(spec.icon);
        const labelEl = document.createElement('span');
        labelEl.textContent = tr(lang, spec.key);
        btn.append(iconWrap.firstElementChild || iconWrap, labelEl);
        btn.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.onAction(spec.kind); });
        this.el.appendChild(btn);
      }
    }
    this.el.style.top = `${Math.max(6, Math.round(topRel - 2))}px`;
    this.el.classList.add('visible');
  }
}
