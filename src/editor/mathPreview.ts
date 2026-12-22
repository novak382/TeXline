import { EditorState, Extension, RangeSetBuilder, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';

export interface ActiveMathBlock {
  tex: string;
  displayMode: boolean;
  from: number;
  to: number;
}

export interface LiveMathConfig {
  liveMathEnabled: boolean;
  inflowPreviewEnabled: boolean;
}

export const setLiveMathConfigEffect = StateEffect.define<Partial<LiveMathConfig>>();
export const bumpMathMacrosEffect = StateEffect.define<number>();

const MATH_ENV_RE = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|flalign\*?)\}([\s\S]*?)\\end\{\1\}/g;

function isEscaped(text: string, idx: number): boolean {
  let bs = 0;
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) bs++;
  return (bs & 1) === 1;
}

function findMathInSlice(slice: string, winStart: number, cursorOffset: number): ActiveMathBlock | null {
  const rel = cursorOffset - winStart;

  if (slice.includes('\\begin{')) {
    MATH_ENV_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MATH_ENV_RE.exec(slice)) !== null) {
      const start = m.index, end = m.index + m[0].length;
      if (start > rel) break;
      if (rel >= start && rel <= end) {
        const env = m[1], inner = m[2].trim();
        if (!inner) return null;
        let tex = env.startsWith('align') || env.startsWith('flalign') ? `\\begin{aligned}${inner}\\end{aligned}`
          : env.startsWith('gather') || env.startsWith('multline') ? `\\begin{gathered}${inner}\\end{gathered}`
          : inner;
        tex = tex.replace(/\\label\{[^}]*\}/g, '').replace(/\\nonumber|\\notag/g, '');
        return { tex, displayMode: true, from: winStart + start, to: winStart + end };
      }
    }
  }

  for (let i = 0; i <= rel && i < slice.length; i++) {
    const ch = slice[i];
    if (ch === '%' && !isEscaped(slice, i)) {
      const nl = slice.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '\\' && !isEscaped(slice, i) && (slice[i + 1] === '[' || slice[i + 1] === '(')) {
      const displayMode = slice[i + 1] === '[';
      const closeIdx = slice.indexOf(displayMode ? '\\]' : '\\)', i + 2);
      if (closeIdx !== -1) {
        const end = closeIdx + 2;
        if (rel >= i && rel <= end) {
          const inner = slice.slice(i + 2, closeIdx).trim();
          return inner ? { tex: inner.replace(/\\label\{[^}]*\}/g, ''), displayMode, from: winStart + i, to: winStart + end } : null;
        }
        i = end - 1;
        continue;
      }
    }
    if (ch === '$' && !isEscaped(slice, i)) {
      const dbl = slice[i + 1] === '$', dLen = dbl ? 2 : 1;
      let found = -1;
      for (let j = i + dLen; j < slice.length; j++) {
        if (slice[j] === '%' && !isEscaped(slice, j)) {
          const nl = slice.indexOf('\n', j);
          if (nl === -1) break;
          j = nl;
          continue;
        }
        if (slice[j] === '$' && !isEscaped(slice, j)) {
          if (dbl && slice[j + 1] === '$') { found = j; break; }
          if (!dbl && slice[j + 1] !== '$') { found = j; break; }
        }
        if (!dbl && slice[j] === '\n' && slice[j + 1] === '\n') break;
      }
      if (found !== -1) {
        const end = found + dLen;
        if (rel >= i && rel <= end) {
          const inner = slice.slice(i + dLen, found).trim();
          return inner ? { tex: inner.replace(/\\label\{[^}]*\}/g, ''), displayMode: dbl, from: winStart + i, to: winStart + end } : null;
        }
        i = end - 1;
      }
    }
  }
  return null;
}

export function findMathAtCursor(docText: string, cursorOffset: number): ActiveMathBlock | null {
  const winStart = Math.max(0, cursorOffset - 3500);
  const winEnd = Math.min(docText.length, cursorOffset + 3500);
  return findMathInSlice(docText.slice(winStart, winEnd), winStart, cursorOffset);
}

export function findMathAtCursorInDoc(doc: Text, cursorOffset: number): ActiveMathBlock | null {
  const winStart = Math.max(0, cursorOffset - 3500);
  const winEnd = Math.min(doc.length, cursorOffset + 3500);
  return findMathInSlice(doc.sliceString(winStart, winEnd), winStart, cursorOffset);
}

export const DEFAULT_KATEX_MACROS: Record<string, string> = {
  '\\R': '\\mathbb{R}', '\\N': '\\mathbb{N}', '\\Z': '\\mathbb{Z}', '\\C': '\\mathbb{C}',
  '\\E': '\\mathbb{E}', '\\P': '\\mathbb{P}', '\\Var': '\\operatorname{Var}',
  '\\Cov': '\\operatorname{Cov}', '\\Tr': '\\operatorname{Tr}', '\\tr': '\\operatorname{tr}',
  '\\diag': '\\operatorname{diag}', '\\supp': '\\operatorname{supp}',
};

let dynamicKatexMacros: Record<string, string> = {};
let dynamicMacrosVersion = 0;
let katexMod: typeof import('katex').default | null = null;
let katexPromise: Promise<typeof import('katex').default> | null = null;

export function loadKatex(): Promise<typeof import('katex').default> {
  if (katexMod) return Promise.resolve(katexMod);
  if (!katexPromise) {
    katexPromise = Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => {
      katexMod = m.default;
      return katexMod;
    });
  }
  return katexPromise;
}

export function setDynamicKatexMacros(macros: Record<string, string>): { changed: boolean; version: number; count: number } {
  const keys = Object.keys(macros).sort(), prev = Object.keys(dynamicKatexMacros).sort();
  const same = keys.length === prev.length && keys.every((k, i) => k === prev[i] && macros[k] === dynamicKatexMacros[k]);
  if (!same) {
    dynamicKatexMacros = { ...macros };
    dynamicMacrosVersion++;
  }
  return { changed: !same, version: dynamicMacrosVersion, count: keys.length };
}

export function getDynamicKatexMacros(): Record<string, string> { return { ...dynamicKatexMacros }; }
export function getDynamicKatexMacroCount(): number { return Object.keys(dynamicKatexMacros).length; }
export function getDynamicKatexMacrosVersion(): number { return dynamicMacrosVersion; }
export function getMergedKatexMacros(): Record<string, string> { return { ...DEFAULT_KATEX_MACROS, ...dynamicKatexMacros }; }

export function renderKatexToStringSync(tex: string, displayMode: boolean): string | null {
  if (!katexMod) return null;
  try {
    return katexMod.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
      macros: getMergedKatexMacros(),
    });
  } catch {
    return null;
  }
}

export function renderMathToElement(el: HTMLElement, block: ActiveMathBlock): boolean {
  const opts = {
    displayMode: block.displayMode,
    throwOnError: false,
    strict: false,
    trust: false,
    maxExpand: 1000,
    macros: getMergedKatexMacros(),
  };
  if (katexMod) {
    try { katexMod.render(block.tex, el, opts); return true; } catch { return false; }
  }
  el.textContent = block.tex;
  void loadKatex().then((k) => {
    if (!el.isConnected) return;
    try { k.render(block.tex, el, opts); } catch { /* ignore */ }
  });
  return true;
}

class InFlowMathPreviewWidget extends WidgetType {
  constructor(readonly tex: string, readonly displayMode: boolean, readonly macroVersion: number) { super(); }
  eq(o: InFlowMathPreviewWidget): boolean {
    return o.tex === this.tex && o.displayMode === this.displayMode && o.macroVersion === this.macroVersion;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `cm-inflow-math-preview${this.displayMode ? ' is-display' : ' is-inline'}`;
    const body = document.createElement('div');
    body.className = 'cm-inflow-math-body';
    renderMathToElement(body, { tex: this.tex, displayMode: this.displayMode, from: 0, to: 0 });
    wrap.appendChild(body);
    return wrap;
  }
  ignoreEvent(): boolean { return true; }
}

function buildInflowDecorations(state: EditorState, cfg: LiveMathConfig, macroVer: number): DecorationSet {
  if (!cfg.inflowPreviewEnabled) return Decoration.none;
  const head = state.selection.main.head;
  const math = findMathAtCursorInDoc(state.doc, head);
  if (!math || !math.tex) return Decoration.none;
  const endLine = state.doc.lineAt(Math.min(math.to, state.doc.length));
  const builder = new RangeSetBuilder<Decoration>();
  builder.add(endLine.to, endLine.to, Decoration.widget({
    widget: new InFlowMathPreviewWidget(math.tex, math.displayMode, macroVer),
    block: true,
    side: 1,
  }));
  return builder.finish();
}

export const liveMathField = StateField.define<{ config: LiveMathConfig; macroVersion: number; decorations: DecorationSet }>({
  create(state) {
    const config: LiveMathConfig = { liveMathEnabled: false, inflowPreviewEnabled: false };
    const macroVersion = getDynamicKatexMacrosVersion();
    return { config, macroVersion, decorations: buildInflowDecorations(state, config, macroVersion) };
  },
  update(val, tr) {
    let { config, macroVersion } = val;
    let changed = false;
    for (const e of tr.effects) {
      if (e.is(setLiveMathConfigEffect)) { config = { ...config, ...e.value }; changed = true; }
      else if (e.is(bumpMathMacrosEffect)) { macroVersion = e.value; changed = true; }
    }
    if (!tr.docChanged && !tr.selection && !changed) return val;
    return { config, macroVersion, decorations: buildInflowDecorations(tr.state, config, macroVersion) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

export const liveMathExtension: Extension = liveMathField;
