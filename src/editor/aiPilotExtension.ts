import { Extension, RangeSet, RangeSetBuilder, StateEffect, StateField, type Text } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, GutterMarker, WidgetType, lineNumberMarkers } from '@codemirror/view';

export interface AiPilotDecorationState {
  active: boolean;
  phase: string;
  line?: number;
  endLine?: number;
  caretPos?: number;
  scopeStartLine?: number;
  scopeEndLine?: number;
}

const MAX_SCOPE_LINES = 120;

export const setAiPilotEffect = StateEffect.define<AiPilotDecorationState | null>();

// Element-class-only gutter marker keeps CodeMirror digits and fold targets intact,
// and never mutates the base `.cm-activeLineGutter::before` 137_ rule.
class AiPilotGutterMarker extends GutterMarker {
  readonly elementClass: string;
  constructor(phase: string) {
    super();
    const safePhase = /^[a-z0-9_-]+$/i.test(phase) ? phase : 'active';
    this.elementClass = `cm-ai-pilot-gutter cm-ai-pilot-${safePhase}`;
  }
  eq(other: AiPilotGutterMarker): boolean {
    return other.elementClass === this.elementClass;
  }
}

class AiGhostCaretWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-ai-ghost-caret';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const GHOST_CARET_WIDGET = new AiGhostCaretWidget();
const SCOPE_LINE_DECO = Decoration.line({ class: 'cm-ai-scope-line' });

interface AiPilotFieldValue {
  state: AiPilotDecorationState | null;
  markers: RangeSet<GutterMarker>;
  decos: DecorationSet;
}

const EMPTY_FIELD_VALUE: AiPilotFieldValue = {
  state: null,
  markers: RangeSet.empty,
  decos: Decoration.none,
};

function clampLine(doc: Text, raw: number): number {
  return Math.max(1, Math.min(doc.lines, Math.round(raw)));
}

function buildFieldValue(doc: Text, state: AiPilotDecorationState | null): AiPilotFieldValue {
  if (!state || !state.active || doc.lines === 0) return EMPTY_FIELD_VALUE;

  const targetLine = typeof state.line === 'number' && Number.isFinite(state.line)
    ? clampLine(doc, state.line)
    : null;

  const markers = targetLine !== null
    ? RangeSet.of(new AiPilotGutterMarker(state.phase).range(doc.line(targetLine).from))
    : RangeSet.empty;

  let scopeStart: number | null = null;
  let scopeEnd: number | null = null;
  if (
    typeof state.scopeStartLine === 'number' && Number.isFinite(state.scopeStartLine) &&
    typeof state.scopeEndLine === 'number' && Number.isFinite(state.scopeEndLine)
  ) {
    const a = clampLine(doc, state.scopeStartLine);
    const b = clampLine(doc, state.scopeEndLine);
    scopeStart = Math.min(a, b);
    scopeEnd = Math.min(Math.max(a, b), scopeStart + MAX_SCOPE_LINES - 1);
  } else if (targetLine !== null) {
    const rawEnd = typeof state.endLine === 'number' && Number.isFinite(state.endLine)
      ? clampLine(doc, state.endLine)
      : targetLine;
    scopeStart = Math.min(targetLine, rawEnd);
    scopeEnd = Math.min(Math.max(targetLine, rawEnd), scopeStart + MAX_SCOPE_LINES - 1);
  }

  let caretPos: number | null = null;
  if (state.phase === 'editing') {
    if (typeof state.caretPos === 'number' && Number.isFinite(state.caretPos)) {
      caretPos = Math.max(0, Math.min(doc.length, Math.round(state.caretPos)));
    } else if (targetLine !== null) {
      caretPos = doc.line(targetLine).to;
    }
  }

  if (scopeStart === null && caretPos === null) {
    return { state, markers, decos: Decoration.none };
  }

  const builder = new RangeSetBuilder<Decoration>();
  let caretInserted = false;
  const caretDeco = Decoration.widget({ widget: GHOST_CARET_WIDGET, side: 1 });

  if (scopeStart !== null && scopeEnd !== null) {
    for (let ln = scopeStart; ln <= scopeEnd; ln++) {
      const lineObj = doc.line(ln);
      if (caretPos !== null && !caretInserted && caretPos < lineObj.from) {
        builder.add(caretPos, caretPos, caretDeco);
        caretInserted = true;
      }
      builder.add(lineObj.from, lineObj.from, SCOPE_LINE_DECO);
      if (caretPos !== null && !caretInserted && caretPos >= lineObj.from && caretPos <= lineObj.to) {
        builder.add(caretPos, caretPos, caretDeco);
        caretInserted = true;
      }
    }
  }

  if (caretPos !== null && !caretInserted) {
    builder.add(caretPos, caretPos, caretDeco);
  }

  return { state, markers, decos: builder.finish() };
}

export const aiPilotStateField = StateField.define<AiPilotFieldValue>({
  create: () => EMPTY_FIELD_VALUE,
  update(val, tr) {
    let explicit: AiPilotDecorationState | null | undefined;
    for (const ef of tr.effects) {
      if (ef.is(setAiPilotEffect)) {
        explicit = ef.value;
      }
    }
    if (explicit !== undefined) {
      if (!explicit || !explicit.active) return EMPTY_FIELD_VALUE;
      return buildFieldValue(tr.newDoc, { ...explicit });
    }
    if (!val.state) return val;
    if (!tr.docChanged) return val;

    const prev = val.state;
    const mappedCaret = typeof prev.caretPos === 'number' && Number.isFinite(prev.caretPos)
      ? tr.changes.mapPos(Math.max(0, Math.min(tr.startState.doc.length, prev.caretPos)), 1)
      : prev.caretPos;
    return buildFieldValue(tr.newDoc, { ...prev, caretPos: mappedCaret });
  },
  provide: (f) => [
    lineNumberMarkers.from(f, (v) => v.markers),
    EditorView.decorations.from(f, (v) => v.decos),
    EditorView.editorAttributes.from(f, (v) => ({ class: v.state?.active ? 'has-ai-pilot' : '' })),
  ],
});

export const aiPilotExtension: Extension = aiPilotStateField;

export function setAiPilotDecoration(view: EditorView, state: AiPilotDecorationState | null): void {
  const cur = view.state.field(aiPilotStateField, false);
  const nextActive = Boolean(state && state.active);
  if (!nextActive && (!cur || !cur.state)) return;
  view.dispatch({ effects: setAiPilotEffect.of(nextActive ? { ...state! } : null) });
}
