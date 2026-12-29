import type { PagePlan } from './readerTypes';

export const maxPartCount = 50, maxPageCount = 5000, maxSources = 32, maxInputBytes = 128 * 1024 * 1024;
export const indices = (count: number, start = 0) => Array.from({ length: count }, (_, i) => start + i);

export function normalizeNumbers(text: string): string {
  return text.trim().replace(/[０-９]/g, n => String(n.charCodeAt(0) - 65296))
    .replace(/[、，]/g, ',').replace(/[–—－]/g, '-');
}

// User-facing ranges refer to one-based positions in the current arrangement.
// Reject overlaps, typos and out-of-range endpoints before allocating pages.
export function parseRanges(text: string, length: number, limit = maxPageCount): number[][] | undefined {
  if (text.length > maxPageCount * 8 || length < 1 || length > maxPageCount) return;
  const parts = normalizeNumbers(text).split(',');
  if (parts.length > limit) return;
  const seen = new Set<number>(), result: number[][] = [];
  for (const range of parts) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(range.trim());
    if (!match) return;
    const from = Number(match[1]), last = Number(match[2] || match[1]);
    if (from < 1 || last > length || from > last) return;
    const part: number[] = [];
    for (let i = from - 1; i < last; ++i) {
      if (seen.has(i)) return;
      part.push(i);
      seen.add(i);
    }
    result.push(part);
  }
  return result;
}

export function formatRanges(selected: number[]): string {
  const groups: string[] = [];
  for (let i = 0; i < selected.length; i++) {
    const from = selected[i];
    while (i + 1 < selected.length && selected[i + 1] === selected[i] + 1) ++i;
    groups.push(from === selected[i] ? String(from + 1) : `${from + 1}–${selected[i] + 1}`);
  }
  return groups.join(', ');
}

export function splitPlans(plan: PagePlan, text: string, every: boolean): PagePlan[] | undefined {
  if (!every) {
    const groups = parseRanges(text, plan.length, maxPartCount);
    if (!groups || groups.length < 2) return;
    return groups.map(group => group.map(i => plan[i]));
  }
  const value = normalizeNumbers(text);
  const size = Number(value);
  if (!/^\d+$/.test(value) || size < 1 || size >= plan.length || Math.ceil(plan.length / size) > maxPartCount) return;
  const parts: PagePlan[] = [];
  for (let i = 0; i < plan.length; i += size) parts.push(plan.slice(i, i + size));
  return parts;
}

// Keep the primary source at index zero. Never let a removed file supply a
// different page when exporting a subset of a plan with multiple imports.
export function packSources(groups: PagePlan[], files: File[]) {
  const remap = new Map([[0, 0]]), others: File[] = [];
  const plans = groups.map(group => group.map(item => {
    const old = item.source;
    if (!remap.has(old)) {
      const file = files[old - 1];
      if (!file) throw Error('readerPages.missing');
      remap.set(old, others.push(file));
    }
    return { ...item, source: remap.get(old)! };
  }));
  return { plans, others };
}

interface Board {
  pages: PagePlan;
  selected: number[];
  cursor: number;
  files: File[];
  originalCount: number;
}
export class OrganizerModel {
  private state: Board;
  private readonly past: Board[] = [];
  private readonly future: Board[] = [];
  private anchor = 0;
  private readonly initial: PagePlan;
  private readonly filePages = new WeakMap<File, number>();

  constructor(count: number, positions: number[]) {
    if (!Number.isInteger(count) || count < 1 || count > maxPageCount) throw Error('readerPages.limit');
    this.initial = indices(count).map(i => ({ source: 0, page: i + 1, rotation: 0 }));
    this.state = { pages: this.initial, selected: [0], cursor: 0, files: [], originalCount: count };
    this.select(positions);
  }
  get pages() { return this.state.pages; }
  get files() { return this.state.files; }
  get originalCount() { return this.state.originalCount; }
  get selected() { return this.state.selected; }
  get cursor() { return this.state.cursor; }
  get changed() {
    return this.pages.length !== this.initial.length ||
      (this.pages !== this.initial && this.pages.some((p,i) => p.source !== 0 || p.page !== i + 1 || p.rotation !== 0));
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  get canDelete() { return this.selected.length > 0 && this.selected.length < this.pages.length; }
  get canMoveLeft() { return this.selected[0] > 0; }
  get canMoveRight() { return this.selected.at(-1)! + 1 < this.pages.length; }

  select(indexes: number[], cursor?: number, keepAnchor = false) {
    const selected = [...new Set(indexes)].sort((a, b) => a - b);
    if (!selected.length || selected.some(i => !Number.isInteger(i) || !this.pages[i])) return;
    if (cursor === undefined || !this.pages[cursor]) cursor = selected[0];
    this.state = { ...this.state, selected, cursor };
    if (!keepAnchor) this.anchor = cursor;
  }
  pick(i: number, extend: boolean, toggle: boolean) {
    if (!Number.isInteger(i) || !this.pages[i]) return;
    if (extend) {
      const range = indices(Math.abs(i - this.anchor) + 1, Math.min(i, this.anchor));
      this.select(toggle ? this.selected.concat(range) : range, i, true);
    } else if (toggle) {
      this.select(this.selected.includes(i) ? this.selected.filter(x => x !== i) : this.selected.concat(i), i);
    } else this.select([i]);
  }

  private set(next: Board) {
    this.state = next;
    this.anchor = this.cursor;
  }
  private commit(pages: PagePlan, selected: number[], files = this.files, originalCount = this.originalCount) {
    this.past.push(this.state);
    this.future.length = 0;
    // At most 32 revisions or 64k page references for this open modal.
    let budget = 64_000;
    for (let i = this.past.length - 1; i >= 0; --i) {
      budget -= this.past[i].pages.length;
      if (budget < 0 || this.past.length - i > 32) {
        this.past.splice(0, i + 1);
        break;
      }
    }
    this.set({ pages, selected, files, originalCount, cursor: selected[0] });
  }
  undo() {
    const previous = this.past.pop();
    if (previous) { this.future.push(this.state); this.set(previous); }
  }
  redo() {
    const next = this.future.pop();
    if (next) { this.past.push(this.state); this.set(next); }
  }
  remove() {
    if (!this.canDelete) return;
    const sel = new Set(this.selected);
    const remaining = this.pages.filter((_, i) => !sel.has(i));
    const next = [Math.min(remaining.length - 1, this.selected[0])];
    // Drop fully removed imports from the active byte and page budgets. Prior
    // boards still retain just the File handles to undo this operation.
    if (this.files.length && new Set(remaining.map(p => p.source).filter(Boolean)).size < this.files.length) {
      const { plans, others } = packSources([remaining], this.files);
      const inputCount = others.reduce((n,f) => n + this.filePages.get(f)!, this.initial.length);
      this.commit(plans[0],next,others,inputCount);
    } else this.commit(remaining,next);
  }
  rotate(delta: -90 | 90) {
    const pages = this.pages.slice();
    for (const index of this.selected) {
      const page = pages[index];
      pages[index] = { ...page, rotation: (page.rotation + delta + 360) % 360 };
    }
    this.commit(pages, this.selected);
  }
  move(step: -1 | 1) {
    if (step < 0 ? !this.canMoveLeft : !this.canMoveRight) return;
    const copy = this.pages.slice();
    for (const i of step < 0 ? this.selected : this.selected.slice().reverse())
      [copy[i], copy[i + step]] = [copy[i + step], copy[i]];
    this.commit(copy, this.selected.map(i => i + step));
  }
  insertBefore(boundary: number) {
    if (!Number.isInteger(boundary) || boundary < 0 || boundary > this.pages.length) return;
    const sel = new Set(this.selected);
    const rest = this.pages.filter((_, i) => !sel.has(i));
    const into = boundary - this.selected.filter(i => i < boundary).length;
    rest.splice(into, 0, ...this.selected.map(i => this.pages[i]));
    if (rest.every((row, i) => row === this.pages[i])) return;
    this.commit(rest, indices(this.selected.length, into));
  }
  append(batch: { file: File; count: number }[]) {
    if (!batch.length) return;
    const total = this.originalCount + batch.reduce((n, doc) => n + doc.count, 0);
    if (total > maxPageCount || this.files.length + batch.length >= maxSources ||
        batch.some(source => !Number.isInteger(source.count) || source.count < 1)) throw Error('readerPages.limit');
    const pages = this.pages.slice(), files = this.files.slice();
    for (const {file, count} of batch) {
      this.filePages.set(file, count);
      const source = files.push(file);
      for (let page = 1; page <= count; page++) pages.push({ source, page, rotation: 0 });
    }
    this.commit(pages, indices(pages.length - this.pages.length, this.pages.length), files, total);
  }
}
