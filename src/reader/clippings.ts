import { readingCenter, type PdfReadingCenter } from '../pdf/readingCenter';
import type { PdfViewerController } from '../pdf/pdfViewer';

export type Box = [page: number, left: number, top: number, width: number, height: number];
export interface Clip { text: string; page: number; end: number; boxes: Box[] }
export interface Position { center?: PdfReadingCenter; narrow: boolean }
export interface Entry extends Clip { key: string }
// Local boxes are always in intrinsic display space before view rotation.
export function turnBox(box: Box, angle:number): Box {
  const [page,x,y,w,h]=box;
  const unit=(value:number)=>Math.max(0,Math.min(1,value));
  switch ((angle%360+360)%360) {
    case 90: return [page,unit(1-y-h),x,h,w];
    case 180:return [page,unit(1-x-w),unit(1-y-h),w,h];
    case 270:return [page,y,unit(1-x-w),h,w];
    default:return box;
  }
}
export function originalClip(clip: Clip, angle:number): Clip {
  return {...clip,boxes:clip.boxes.map(box=>turnBox(box,-angle))};
}
const maxBoxes = 360, maxText = 4096;
export function pageLabel(clip: Clip) {
  return clip.page === clip.end ? String(clip.page) : `${clip.page}–${clip.end}`;
}

// Store only explicit highlights/bookmarks, separately from the disposable reading position.
// One key per edit avoids overwriting another window's edits on close.
export class Notebook {
  readonly prefix: string;
  constructor(id: string, private count: () => number) {
    this.prefix = /^[a-f0-9]{64}$/.test(id) ? 'reader.v1.' + id + '.' : '';
  }
  position(): Position {
    try {
      const data = JSON.parse(this.prefix && localStorage.getItem('pos.' + this.prefix) || '{}');
      return { center: readingCenter(data.center), narrow: data.narrow !== false };
    } catch { return { narrow: true }; }
  }
  remember(center: PdfReadingCenter | undefined, narrow: boolean) {
    if (!center || !this.prefix) return;
    try {
      const key = 'pos.' + this.prefix;
      const recent = JSON.parse(localStorage.getItem('recent.v1') || '[]');
      const keys = [key, ...recent.filter((s: string) => /^pos\.reader\.v1\.[a-f0-9]{64}\.$/.test(s) && s !== key)];
      for (const k of keys.slice(96)) localStorage.removeItem(k);
      localStorage.setItem('recent.v1', JSON.stringify(keys.slice(0, 96)));
      localStorage.setItem(key, JSON.stringify({ center, narrow }));
    } catch { /* Storage can be unavailable. Never evict user notes. */ }
  }
  list(): Entry[] {
    if (!this.prefix) return [];
    const entries: Entry[] = [];
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(this.prefix)) continue;
        let c:Clip;
        try { c=JSON.parse(localStorage.getItem(key)!); } catch { continue; }
        if (!Number.isInteger(c?.page) || c.page < 1 || !Number.isInteger(c.end) || c.end < c.page ||
            c.end > this.count() || typeof c.text !== 'string' || c.text.length > maxText ||
            !Array.isArray(c.boxes) || c.boxes.length > maxBoxes ||
            !c.boxes.every(r => Array.isArray(r) && r.length === 5 && Number.isInteger(r[0]) &&
              r[0] >= c.page && r[0] <= c.end && r.slice(1).every(v => Number.isFinite(v) && v >= 0 && v <= 1))) continue;
        entries.push({ ...c, key });
      }
    } catch { /* Keep valid entries. */ }
    return entries.sort((a, b) => a.page - b.page || (a.boxes[0]?.[2] ?? 0) - (b.boxes[0]?.[2] ?? 0));
  }
  add(clip: Clip): boolean {
    try {
      if (!this.prefix || this.list().length >= 160) return false;
      const key = this.prefix + (clip.text ? crypto.randomUUID() : 'p' + clip.page);
      localStorage.setItem(key, JSON.stringify(clip));
      return true;
    } catch { return false; }
  }
  remove(entry: Entry): boolean {
    try {
      if (!this.prefix || !entry.key.startsWith(this.prefix)) return false;
      localStorage.removeItem(entry.key);
      return true;
    } catch { return false; }
  }
}

export function selectionClip(scroll: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const pageOf = (node: Node) => {
    const el = node instanceof Element ? node : node.parentElement;
    return scroll.contains(node) && el?.closest('.pdf-text-layer') ?
      Number(el.closest<HTMLElement>('.pdf-page-wrap')?.dataset.page) : 0;
  };
  const page = pageOf(range.startContainer), end = pageOf(range.endContainer);
  if (!page || end < page) return;
  const text = selection.toString().trim();
  if (!text) return;
  const clip: Clip = { text, page, end, boxes: [] };
  let last: DOMRect | undefined;
  const viewport = scroll.getBoundingClientRect();
  let complete = text.length <= maxText && end - page < 8;
  // Range.getClientRects on the entire selection can include whole page containers.
  // Intersect text runs only, retaining the PDF.js geometry at the current zoom.
  for (let i = page; i <= end; i++) {
    const wrap = scroll.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${i}"]`);
    const layer = wrap?.querySelector('.pdf-text-layer');
    if (!layer || !wrap) return;
    const bounds = wrap.getBoundingClientRect();
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let node: Node | null, seen = false;
    while ((node = walker.nextNode())) {
      if (!range.intersectsNode(node)) continue;
      const part = document.createRange();
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      for (const r of part.getClientRects()) {
        if (r.width < .1 || !r.height) continue;
        seen = true;
        if (r.bottom > viewport.top && r.top < viewport.bottom && r.right > 0 && r.left < innerWidth) last = r;
        if (clip.boxes.length >= maxBoxes) complete = false;
        if (!complete) continue;
        const unit = (n: number) => Math.round(1e5 * Math.max(0, Math.min(1, n))) / 1e5;
        clip.boxes.push([i, unit((r.left - bounds.left) / bounds.width), unit((r.top - bounds.top) / bounds.height),
          unit(r.width / bounds.width), unit(r.height / bounds.height)]);
      }
    }
    if (!seen) return;
  }
  if (last) return { clip, last, complete };
}

export function paintNotes(viewer: PdfViewerController, scroll: HTMLElement, notes: Entry[]) {
  for (const el of scroll.querySelectorAll('.r-marks')) el.remove();
  const layers = new Map<number, HTMLElement>();
  const angle=viewer.getReaderRotation();
  for (const c of notes) for (const box of c.boxes) {
    const [p, x, y, w, h]=turnBox(box,angle);
    let layer = layers.get(p);
    if (!layer) {
      const wrap = viewer.getPageMeta(p)?.wrap;
      if (!wrap) continue;
      layer = document.createElement('div');
      layer.className = 'r-marks';
      wrap.append(layer);
      layers.set(p, layer);
    }
    const rect = document.createElement('i');
    rect.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;
    layer.append(rect);
  }
}
