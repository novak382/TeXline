import { Extension, RangeSet, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, GutterMarker, gutter, hoverTooltip, Tooltip } from '@codemirror/view';
import type { Diagnostic } from '../bridge/nativeBridge';
import { explainTexDiagnostic, Lang, tr } from '../ui/i18n';

export const setDiagnosticsEffect = StateEffect.define<Diagnostic[]>();

class DiagGutterDot extends GutterMarker {
  constructor(readonly severity: 'error' | 'warning') { super(); }
  eq(o: DiagGutterDot) { return o.severity === this.severity; }
  toDOM() { const el = document.createElement('span'); el.className = `tl-diag-dot is-${this.severity}`; return el; }
}

const errDot = new DiagGutterDot('error'), warnDot = new DiagGutterDot('warning');
const errLineDeco = Decoration.line({ class: 'cm-diag-error-line' }), warnLineDeco = Decoration.line({ class: 'cm-diag-warn-line' });

interface DiagState { items: Diagnostic[]; byLine: Map<number, Diagnostic[]>; lineDecos: DecorationSet; gutterMarkers: RangeSet<GutterMarker>; }

function buildDiagState(docLines: number, docLineFn: (n: number) => { from: number }, items: Diagnostic[]): DiagState {
  const byLine = new Map<number, Diagnostic[]>();
  for (const d of items) {
    if (d.line >= 1 && d.line <= docLines) (byLine.get(d.line) ?? byLine.set(d.line, []).get(d.line)!).push(d);
  }
  const db = new RangeSetBuilder<Decoration>(), gb = new RangeSetBuilder<GutterMarker>();
  for (const ln of Array.from(byLine.keys()).sort((a, b) => a - b)) {
    const hasErr = byLine.get(ln)!.some((d) => d.severity === 'error'), pos = docLineFn(ln).from;
    db.add(pos, pos, hasErr ? errLineDeco : warnLineDeco);
    gb.add(pos, pos, hasErr ? errDot : warnDot);
  }
  return { items, byLine, lineDecos: db.finish(), gutterMarkers: gb.finish() };
}

export const diagnosticsField = StateField.define<DiagState>({
  create: () => ({ items: [], byLine: new Map(), lineDecos: Decoration.none, gutterMarkers: RangeSet.empty }),
  update(val, trObj) {
    for (const e of trObj.effects) if (e.is(setDiagnosticsEffect)) return buildDiagState(trObj.state.doc.lines, (n) => trObj.state.doc.line(n), e.value);
    if (trObj.docChanged && val.items.length) return { ...val, lineDecos: val.lineDecos.map(trObj.changes), gutterMarkers: val.gutterMarkers.map(trObj.changes) };
    return val;
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.lineDecos),
    EditorView.editorAttributes.from(f, v => ({ class: v.gutterMarkers.size ? 'has-diagnostics' : '' })),
  ],
});

export function createInlineDiagnosticsExtension(getLang: () => Lang): Extension {
  const diagGutter = gutter({ class: 'cm-diag-gutter', markers: (v) => v.state.field(diagnosticsField).gutterMarkers });
  const diagHover = hoverTooltip((view: EditorView, pos: number): Tooltip | null => {
    const st = view.state.field(diagnosticsField, false);
    if (!st?.byLine.size) return null;
    const lineObj = view.state.doc.lineAt(pos), list = st.byLine.get(lineObj.number);
    if (!list?.length) return null;
    const lang = getLang();
    return {
      pos: lineObj.from, end: lineObj.to, above: true,
      create() {
        const dom = document.createElement('div'); dom.className = 'tl-diag-tooltip';
        for (const d of list) {
          const row = document.createElement('div'); row.className = 'tl-diag-tip-row';
          const badge = document.createElement('span'); badge.className = d.severity === 'error' ? 'diag-badge-err' : 'diag-badge-warn';
          badge.textContent = tr(lang, d.severity === 'error' ? 'diagErr' : 'diagWarn');
          const msg = document.createElement('span'); msg.className = 'tl-diag-tip-msg'; msg.textContent = d.message;
          row.append(badge, msg); dom.appendChild(row);
          const hint = explainTexDiagnostic(d.message, lang);
          if (hint) { const h = document.createElement('div'); h.className = 'tl-diag-tip-hint'; h.textContent = hint; dom.appendChild(h); }
        }
        return { dom };
      },
    };
  }, { hoverTime: 180 });
  return [diagnosticsField, diagGutter, diagHover];
}
