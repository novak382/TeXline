import { EditorSelection, type Text } from '@codemirror/state';
import type { ViewUpdate } from '@codemirror/view';
import type { LatexEditorController, OutlineHeading } from '../../editor/latexEditor';
import type { PinnedRefTarget } from './pinnedRefPanel';
import type { PdfReadingCenter } from '../../pdf/readingCenter';
import { lineAnchor, relocateLines, selectionHint } from '../collaboration/writingPosition';

export type ReadingDirection = -1 | 1;

export interface ReadingPoint {
  buffer: string;
  filePath?: string;
  selection: EditorSelection;
  scope: OutlineHeading | null;
  folded: boolean;
  top: number;
  left: number;
  width: number;
  topPosition: number;
  offset: number;
  pin: PinnedRefTarget | null;
  pinEdited?: boolean;
  root?: string;
  pdf?: { path: string; center: PdfReadingCenter; pages?: number };
  pending?: { anchors: { hint: string; col: number }[]; selected: (string | undefined)[]; topDelta: number };
}

// Keep offsets, not documents, editor states, rendered pages or undo stacks.
export function readingPoint(editor: LatexEditorController, buffer: string, scope: OutlineHeading | null,
  pin: PinnedRefTarget | null, root?: string, pdf?: ReadingPoint['pdf'], filePath?: string): ReadingPoint {
  const view = editor.view, dom = view.scrollDOM;
  const block = view.lineBlockAtHeight(Math.max(0, dom.scrollTop - view.documentPadding.top));
  return {
    buffer, filePath, selection: view.state.selection, folded: editor.isPreambleFolded(),
    scope: scope && { ...scope }, root, pdf,
    top: dom.scrollTop, left: dom.scrollLeft, width: dom.clientWidth, topPosition: block.from,
    offset: dom.scrollTop - block.top - view.documentPadding.top,
    // A non-theorem PDF pin can have no label. Bound the fallback excerpt.
    pin: pin && structuredClone({ ...pin, sourceExcerpt: pin.sourceExcerpt.slice(0, 4096) }),
  };
}

export function sameLocation(a: ReadingPoint, b: ReadingPoint): boolean {
  const x = a.pdf?.center, y = b.pdf?.center;
  return !a.pending && !b.pending && a.buffer === b.buffer && a.filePath === b.filePath &&
    a.selection.eq(b.selection) && a.scope?.line === b.scope?.line &&
    a.folded === b.folded && a.pin?.filePath === b.pin?.filePath && a.pin?.label === b.pin?.label &&
    a.pin?.startLine === b.pin?.startLine && a.root === b.root &&
    Math.abs(a.top - b.top) < 2 && Math.abs(a.left - b.left) < 2 &&
    a.pdf?.path === b.pdf?.path && a.pdf?.pages === b.pdf?.pages &&
    ((!x && !y) || !!(x && y && x.page === y.page && x.fit === y.fit &&
      Math.abs(x.x - y.x) < .002 && Math.abs(x.y - y.y) < .002 && Math.abs(x.scale - y.scale) < .001));
}

function displaced(point: ReadingPoint, doc: Text): NonNullable<ReadingPoint['pending']> {
  const anchor = (at: number) => {
    const line = doc.lineAt(at);
    return { hint: lineAnchor(doc, line.number), col: at - line.from };
  };
  return {
    anchors: point.selection.ranges.flatMap(r => [anchor(r.anchor), anchor(r.head)]),
    selected: point.selection.ranges.map(r => selectionHint(doc, r.from, r.to)),
    topDelta: doc.lineAt(point.topPosition).number - doc.lineAt(point.selection.main.head).number,
  };
}

function recover(point: ReadingPoint, doc: Text, positions?: ReadonlyMap<string, number>): boolean {
  const { anchors, selected, topDelta } = point.pending!;
  const lines = positions ? anchors.map(a => positions.get(a.hint) ?? 0) : relocateLines(doc, ...anchors.map(a => a.hint));
  if (lines.some(line => !line)) return false;
  const at = (i: number) => {
    const line = doc.line(lines[i]);
    return line.from + Math.min(anchors[i].col, line.length);
  };
  // Never select unrelated replacement text on return to a rewritten line.
  const unchanged = anchors.every((a, i) => a.hint.split(':')[1] === lineAnchor(doc, lines[i]).split(':')[1]) &&
    selected.every((s, i) => s !== undefined && s === selectionHint(doc, at(i * 2), at(i * 2 + 1)));
  const index = point.selection.mainIndex;
  point.selection = unchanged ? EditorSelection.create(
    point.selection.ranges.map((_, i) => EditorSelection.range(at(i * 2), at(i * 2 + 1))), index,
  ) : EditorSelection.single(at(index * 2 + 1));
  const target = doc.lineAt(point.selection.main.head).number;
  point.topPosition = doc.line(Math.max(1, Math.min(doc.lines, target + topDelta))).from;
  point.scope = null; // a proof can now belong to another chapter
  point.pending = undefined;
  return true;
}

export class ReadingHistory {
  private back: ReadingPoint[] = [];
  private ahead: ReadingPoint[] = [];
  private restoring = false;

  get busy(): boolean { return this.restoring; }
  get size(): number { return this.back.length + this.ahead.length; }
  can(direction: ReadingDirection): boolean {
    return (direction === -1 ? this.back : this.ahead).length > 0;
  }

  remember(point: ReadingPoint): void {
    if (this.restoring) return;
    this.ahead.length = 0;
    const prior = this.back.at(-1);
    if (prior && sameLocation(point, prior)) return;
    if (this.back.length >= 64) this.back.shift();
    this.back.push(point);
  }

  forget(buffer: string): void {
    this.back = this.back.filter(p => p.buffer !== buffer);
    this.ahead = this.ahead.filter(p => p.buffer !== buffer);
  }

  // Apply CodeMirror's existing change description, without keeping it.
  remap(buffer: string, { changes, startState, state }: Pick<ViewUpdate, 'changes' | 'startState' | 'state'>): void {
    if (!this.size || changes.empty) return;
    const before = startState.doc, after = state.doc;
    let replaced = false, multiline = false;
    changes.iterChangedRanges((from, to) => {
      if (from === to) return;
      if (from === 0 && to === before.length) replaced = true;
      if (!multiline && to > before.lineAt(from).to) multiline = true;
    });
    if (replaced && after.lines < 2) { this.forget(buffer); return; }
    for (const stack of [this.back, this.ahead]) for (let i = stack.length - 1; i >= 0; --i) {
      const p = stack[i];
      if (p.buffer !== buffer) continue;
      if (p.pin) p.pinEdited = true;
      if (p.pending) continue; // no retained reference to the old document
      if (p.topPosition > before.length || p.selection.ranges.some(r => r.to > before.length)) {
        stack.splice(i, 1);
        continue;
      }
      if (replaced || (multiline && p.selection.ranges.some(r => changes.touchesRange(r.from, r.to)))) {
        if (p.selection.ranges.length > 8) { stack.splice(i, 1); continue; }
        p.pending = displaced(p, before);
        p.width = -1;
        p.pdf = undefined; // pagination cannot be trusted across a rewritten block
        // Resolve heavy rewrites lazily and only for a visited location.
        if (after.length < 12000 && this.size < 9 && !recover(p, after)) stack.splice(i, 1);
        continue;
      }
      p.selection = p.selection.map(changes, 1);
      p.topPosition = changes.mapPos(p.topPosition, 1);
      p.width = -1; // remeasure the saved text anchor instead of reusing pixel coordinates
      if (p.scope) {
        const start = before.line(Math.min(before.lines, p.scope.line)).from;
        const end = before.line(Math.min(before.lines, p.scope.endLine)).to;
        p.scope.line = after.lineAt(changes.mapPos(start, 1)).number;
        p.scope.endLine = after.lineAt(changes.mapPos(end, -1)).number;
        if (p.scope.endLine < p.scope.line) p.scope = null;
      }
    }
  }

  private recoverBuffer(buffer: string, doc: Text): void {
    const unique = new Set<string>();
    for (const stack of [this.back, this.ahead]) for (const p of stack) {
      if (p.pending && p.buffer === buffer) for (const a of p.pending.anchors) unique.add(a.hint);
    }
    const keys = [...unique], lines = relocateLines(doc, ...keys);
    const positions = new Map(keys.map((key, index) => [key, lines[index]]));
    for (const stack of [this.back, this.ahead]) for (let i = stack.length - 1; i >= 0; --i) {
      const p = stack[i];
      if (p.pending && p.buffer === buffer && !recover(p, doc, positions)) stack.splice(i, 1);
    }
  }

  async travel(direction: ReadingDirection, current: ReadingPoint,
    restore: (point: ReadingPoint) => Promise<boolean>, lookup?: (point: ReadingPoint) => Text | undefined): Promise<boolean> {
    if (this.restoring) return false;
    this.restoring = true;
    try {
      const from = direction === -1 ? this.back : this.ahead;
      const to = direction === -1 ? this.ahead : this.back;
      while (from.length) {
        const candidate = from.at(-1)!;
        if (candidate.pending) {
          const doc = lookup?.(candidate);
          if (doc) this.recoverBuffer(candidate.buffer, doc);
          else from.pop();
          continue;
        }
        if (!sameLocation(candidate, current)) break;
        from.pop();
      }
      const point = from.at(-1);
      if (!point || !await restore(point) || from.at(-1) !== point ||
          from !== (direction === -1 ? this.back : this.ahead)) return false;
      from.pop();
      to.push(current);
      return true;
    } finally {
      this.restoring = false;
    }
  }
}
