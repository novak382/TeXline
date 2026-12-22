import { Extension, RangeSet, RangeValue, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { foldService } from '@codemirror/language';
import { Lang, tr } from '../ui/i18n';

const HEADING_LEVEL: Record<string, 1 | 2 | 3> = { part: 1, chapter: 1, section: 1, subsection: 2, subsubsection: 3 };

export const setManuscriptScopeEffect = StateEffect.define<{ fromLine: number; toLine: number } | null>();
export const setPreambleFoldedEffect = StateEffect.define<boolean>();
export const setPreambleLangEffect = StateEffect.define<Lang>();

export interface PreambleRange {
  startLine: number;
  endLine: number;
  from: number;
  to: number;
  lineCount: number;
  meta: string;
  texProgram: string;
  texRoot: string;
  docClass: string;
}

export function findPreambleRange(doc: Text): PreambleRange | null {
  const maxScan = Math.min(doc.lines, 400);
  let docClassLine = -1, beginDocLine = -1, docClass = '', texProgram = '', texRoot = '';
  for (let ln = 1; ln <= maxScan; ln++) {
    const t = doc.line(ln).text;
    if (!texProgram) { const pm = /^%\s*!TEX\s+(?:TS-)?program\s*=\s*([a-zA-Z0-9_-]+)/i.exec(t); if (pm) texProgram = pm[1].trim(); }
    if (!texRoot) { const rm = /^%\s*!TEX\s+root\s*=\s*(.+)$/i.exec(t); if (rm) texRoot = rm[1].trim(); }
    if (docClassLine < 0) { const dm = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(t); if (dm) { docClassLine = ln; docClass = dm[1].trim(); } }
    if (/^\s*\\begin\{document\}/.test(t)) { beginDocLine = ln; break; }
  }
  if (docClassLine < 0 || beginDocLine < 4) return null;
  const meta = [texProgram, docClass].filter(Boolean).join(' · ') || 'LaTeX';
  return {
    startLine: 1, endLine: beginDocLine, from: doc.line(1).from, to: doc.line(beginDocLine).to,
    lineCount: beginDocLine, meta, texProgram, texRoot, docClass,
  };
}

class PreambleFoldWidget extends WidgetType {
  constructor(readonly info: PreambleRange, readonly lang: Lang) { super(); }
  eq(o: PreambleFoldWidget): boolean {
    return o.info.lineCount === this.info.lineCount && o.info.meta === this.info.meta &&
      o.info.texProgram === this.info.texProgram && o.info.texRoot === this.info.texRoot && o.lang === this.lang;
  }
  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'cm-preamble-fold-bar';
    bar.setAttribute('role', 'button');
    bar.setAttribute('tabindex', '0');

    const left = document.createElement('span');
    left.className = 'cm-preamble-fold-meta';
    const chev = document.createElement('span');
    chev.className = 'cm-preamble-chev';
    chev.textContent = '▸';
    const metaLabel = document.createElement('span');
    metaLabel.textContent = tr(this.lang, 'manuscript.preambleLines', { v0: this.info.docClass || 'LaTeX', lineCount: this.info.lineCount });
    left.append(chev, metaLabel);

    const mkMagic = (action: 'program' | 'root', title: string, text: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cm-magic-btn';
      b.dataset.magicAction = action;
      b.title = title;
      b.textContent = text;
      return b;
    };
    left.appendChild(mkMagic('program', '% !TEX program', this.info.texProgram || 'auto'));
    if (this.info.texRoot) left.appendChild(mkMagic('root', `% !TEX root = ${this.info.texRoot}`, `root: ${this.info.texRoot}`));

    const right = document.createElement('span');
    right.className = 'cm-preamble-fold-action';
    right.textContent = tr(this.lang, 'preambleFoldExpand');
    bar.append(left, right);

    const expand = (ev: Event) => {
      if ((ev.target as HTMLElement | null)?.closest('.cm-magic-btn')) { ev.stopPropagation(); return; }
      ev.preventDefault();
      ev.stopPropagation();
      view.dispatch({ effects: setPreambleFoldedEffect.of(false) });
      view.focus();
    };
    bar.addEventListener('mousedown', (ev) => { if (!(ev.target as HTMLElement | null)?.closest('.cm-magic-btn')) expand(ev); });
    bar.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') expand(ev); });
    return bar;
  }
  ignoreEvent(ev: Event): boolean { return !(ev.target as HTMLElement | null)?.closest('.cm-magic-btn'); }
}

function buildPreambleFoldDecos(folded: boolean, lang: Lang, range: PreambleRange | null): DecorationSet {
  if (!folded || !range) return Decoration.none;
  return Decoration.set([Decoration.replace({ widget: new PreambleFoldWidget(range, lang), block: true }).range(range.from, range.to)]);
}

export const preambleFoldField = StateField.define<{ folded: boolean; lang: Lang; range: PreambleRange | null; decorations: DecorationSet }>({
  create(state) { return { folded: false, lang: 'zh', range: findPreambleRange(state.doc), decorations: Decoration.none }; },
  update(val, trObj) {
    let { folded, lang } = val;
    let changed = false;
    for (const e of trObj.effects) {
      if (e.is(setPreambleFoldedEffect)) { folded = e.value; changed = true; }
      else if (e.is(setPreambleLangEffect)) { lang = e.value; changed = true; }
    }
    let touchesPreamble = false;
    if (trObj.docChanged) {
      const oldLimit = val.range
        ? val.range.to + 256
        : trObj.startState.doc.line(Math.min(trObj.startState.doc.lines, 400)).to + 256;
      const newLimit = val.range
        ? val.range.to + 256
        : trObj.state.doc.line(Math.min(trObj.state.doc.lines, 400)).to + 256;
      trObj.changes.iterChangedRanges((fromA, _toA, fromB) => {
        if (fromA <= oldLimit || fromB <= newLimit) touchesPreamble = true;
      });
      if (touchesPreamble) changed = true;
    }
    const range = touchesPreamble ? findPreambleRange(trObj.state.doc) : val.range;
    if (folded && range && trObj.selection) {
      const head = trObj.state.selection.main.head;
      if (head > range.from && head < range.to) { folded = false; changed = true; }
    }
    return changed ? { folded, lang, range, decorations: buildPreambleFoldDecos(folded, lang, range) } : val;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

// CM asks for folds on every visible heading after an edit. Index only boundaries,
// remapping untouched positions with the document's change set.
const sectionStart = /^\s*\\(part|chapter|section|subsection|subsubsection)\*?(\[[^\]]*\])?\{/;
class FoldBoundary extends RangeValue {
  constructor(readonly rank: number) { super(); }
}
function boundaries(doc: Text, first: number, last: number) {
  const found = [];
  const iter = doc.iterLines(first, last + 1);
  let pos = doc.line(first).from;
  while (!iter.next().done) {
    const line = iter.value;
    if (line.includes('\\')) {
      const section = sectionStart.exec(line);
      if (section) found.push(new FoldBoundary(HEADING_LEVEL[section[1]]).range(pos));
      else if (/^\s*\\end\{document\}/.test(line)) found.push(new FoldBoundary(0).range(pos));
    }
    pos += line.length + 1;
  }
  return found;
}
const foldBoundaries = StateField.define<RangeSet<FoldBoundary>>({
  create: state => RangeSet.of(boundaries(state.doc, 1, state.doc.lines)),
  update(index, tr) {
    if (!tr.docChanged) return index;
    const doc = tr.newDoc;
    let mapped = index.map(tr.changes), last = 0;
    tr.changes.iterChangedRanges((_a, _b, from, to) => {
      const first = Math.max(last + 1, doc.lineAt(from).number);
      last = doc.lineAt(to).number;
      if (first > last) return;
      const start = doc.line(first).from, end = doc.line(last).to;
      mapped = mapped.update({
        filterFrom: start, filterTo: end, filter: pos => pos < start || pos > end,
        add: boundaries(doc, first, last),
      });
    });
    return mapped;
  },
});

export const latexFoldService = foldService.of((state, lineStart, lineEnd) => {
  const doc = state.doc, line = doc.lineAt(lineStart), text = line.text;
  const envM = /^\s*\\begin\{([a-zA-Z*]+)\}/.exec(text);
  if (envM && envM[1] !== 'document') {
    const esc = envM[1].replace('*', '\\*');
    const openRe = new RegExp(`\\\\begin\\{${esc}\\}`), closeRe = new RegExp(`\\\\end\\{${esc}\\}`);
    for (let ln = line.number + 1, depth = 1; ln <= Math.min(doc.lines, line.number + 400); ln++) {
      const t = doc.line(ln).text;
      if (openRe.test(t)) depth++;
      if (closeRe.test(t) && --depth === 0) return { from: lineEnd, to: doc.line(ln).to };
    }
  }
  const secM = sectionStart.exec(text);
  if (secM) {
    const rank = HEADING_LEVEL[secM[1]];
    let endLine = doc.lines;
    const next = state.field(foldBoundaries).iter(lineEnd + 1);
    while (next.value && next.value.rank > rank) next.next();
    if (next.value) endLine = doc.lineAt(next.from).number - 1;
    while (endLine > line.number && doc.line(endLine).text.trim() === '') endLine--;
    if (endLine > line.number) return { from: lineEnd, to: doc.line(endLine).to };
  }
  return null;
});

export const manuscriptField = StateField.define<{ scope: { fromLine: number; toLine: number } | null; lastBuildMs: number }>({
  create: () => ({ scope: null, lastBuildMs: 0 }),
  update(val, trObj) {
    let scope = val.scope, changed = false;
    for (const e of trObj.effects) if (e.is(setManuscriptScopeEffect)) { scope = e.value; changed = true; }
    return (trObj.docChanged || changed) ? { scope, lastBuildMs: 0 } : val;
  },
});

export function getLastManuscriptBuildMs(view: EditorView): number {
  return view.state.field(manuscriptField, false)?.lastBuildMs ?? 0;
}

export const livingManuscriptExtension: Extension = [manuscriptField, preambleFoldField, foldBoundaries, latexFoldService];
