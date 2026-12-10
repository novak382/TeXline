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

export function detectContextBlockAtCursor(text: string, pos: number): ActiveContextBlock | null {
  let best: ActiveContextBlock | null = null, bestSpan = Infinity;
  const winStart = Math.max(0, pos - 6000), slice = text.slice(winStart, Math.min(text.length, pos + 6000)), relPos = pos - winStart;
  for (const { kind, re } of ENV_CHECKS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      const s = m.index, e = s + m[0].length;
      if (relPos >= s && relPos <= e && e - s < bestSpan) {
        bestSpan = e - s;
        best = { kind, lineNo: text.slice(0, winStart + s).split('\n').length, from: winStart + s, to: winStart + e, env: m[1] };
      }
    }
  }
  return best;
}

export class AmbientContextChipController {
  private el: HTMLElement;
  private lastKey = '';
  private current: ActiveContextBlock | null = null;
  constructor(container: HTMLElement, private getLang: () => Lang, private onAction: (kind: ContextActionKind) => void) {
    this.el = document.createElement('div');
    this.el.className = 'ambient-chip-bar';
    container.appendChild(this.el);
  }
  public hide(): void { this.current = null; this.lastKey = ''; this.el.classList.remove('visible'); }
  public getCurrent(): ActiveContextBlock | null { return this.current; }
  public update(view: EditorView, focusMode: boolean): void {
    if (focusMode) { this.hide(); return; }
    const hit = detectContextBlockAtCursor(view.state.doc.toString(), view.state.selection.main.head);
    if (!hit) { this.hide(); return; }
    const coords = view.coordsAtPos(view.state.doc.line(Math.max(1, Math.min(hit.lineNo, view.state.doc.lines))).from);
    const paneRect = this.el.parentElement?.getBoundingClientRect();
    if (!coords || !paneRect) { this.hide(); return; }
    const topRel = coords.top - paneRect.top;
    if (topRel < 4 || topRel > paneRect.height - 34) { this.hide(); return; }
    const lang = this.getLang(), key = `${hit.kind}:${hit.lineNo}:${lang}`;
    this.current = hit;
    if (key !== this.lastKey) {
      this.lastKey = key; this.el.innerHTML = '';
      const spec = ENV_CHECKS.find((c) => c.kind === hit.kind);
      if (spec) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'ambient-chip-btn';
        btn.innerHTML = `${monoIcon(spec.icon)}<span>${tr(lang, spec.key)}</span>`;
        btn.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.onAction(spec.kind); });
        this.el.appendChild(btn);
      }
    }
    this.el.style.top = `${Math.max(6, Math.round(topRel - 2))}px`;
    this.el.classList.add('visible');
  }
}
