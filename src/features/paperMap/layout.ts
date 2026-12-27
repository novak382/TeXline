import type { PaperEdge, PaperGraph, PaperLevel, PaperNode } from './types';

interface Point { x: number; y: number }
interface Box extends Point { w: number; h: number }
interface Neighbor { node: PaperNode; edge: PaperEdge }
export interface MapItem extends Box {
  node: PaperNode;
  role: 'focus' | 'heading' | 'branch' | 'neighbor' | 'context' | 'compact';
  align?: 'left' | 'right';
  edge?: PaperEdge;
  media?: number;
  footer?: boolean;
  lines?: number;
}
interface Wire {
  path: string;
  from?: string;
  to?: string;
  spine?: boolean;
  tone: 'strong' | 'light' | 'quiet';
  primary?: boolean;
  edge?: PaperEdge;
}
export interface MapLayout {
  width: number; height: number;
  page: number; pages: number;
  items: MapItem[];
  wires: Wire[];
  dots: (Point & { tone: Wire['tone']; joint?: boolean })[];
  origin: Point;
  focus: MapItem;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const wrap = (n: number, len: number) => ((n % len) + len) % len;
const visual = (n: PaperNode) => n.kind === 'figure' || n.kind === 'table';
const point = (x: number, y: number): Point => ({ x, y });
const ctr = (r: Box) => point(r.x + r.w / 2, r.y + r.h / 2);
const pos = (p: Point) => p.x + ' ' + p.y;
const dot = (p: Point, tone: Wire['tone'], joint = false) => ({ ...p, tone, joint });

export const mapFontSize = (w: number) => clamp(w / 76, 16, 21);

// Size the exact display string, including the two full-width book marks.
// Slots are computed only for visible objects, without forcing browser layout.
export function mapTitle(node: PaperNode, focused: boolean, fallback = '') {
  const s = node.title || node.key || node.label || fallback;
  if (!focused && node.kind === 'reference' && node.env?.toLowerCase() === 'book' &&
      /[\u3400-\u9fff]/.test(s) && !/^[《〈]/.test(s)) return '《' + s + '》';
  return node.kind === 'code' || node.kind === 'label' || !node.title
    ? s : s.replace(/([\p{L}\d])--(?=[\p{L}\d])/gu, '$1–');
}

function textWidth(title: string, size: number) {
  let em = 0;
  for (const ch of title) {
    em += ch >= '\u2e80' ? 1.04 : /[il!., :;'|]/.test(ch) ? .34 : /[MWmw]/.test(ch) ? .91 : .64;
    if (em > 72) break;
  }
  return Math.ceil(em * size) + 6;
}

const lead = (a: Point) => 'M' + pos(a) + ' h13';

function arc(a: Point, b: Point, vertical = false, primary = false) {
  const x = (a.x + (primary ? 13 : 0) + b.x) / 2, y = (a.y + b.y) / 2;
  return (primary ? lead(a) : 'M' + pos(a)) + ' C' + (vertical
    ? [a.x, y, b.x, y, b.x, b.y] : [x, a.y, x, b.y, b.x, b.y]).join(' ');
}

function mediaHeight(n: PaperNode, w: number): number {
  if (n.kind === 'figure') {
    const panels = n.images?.length ?? 0;
    return Math.round(w * (panels > 2 ? .63 : panels === 2 ? .32 : .48));
  }
  if (['table', 'algorithm', 'code'].includes(n.kind)) return Math.round(w * .46);
  if (n.mathTex) return /\\(?:begin|sum|int|frac|prod)\b/.test(n.mathTex) ? 94 : 62;
  if (n.kind === 'reference' && n.bib) return n.bib.venue || (n.bib.author || '').length > 22 ? 68 : 40;
  return n.summary || ['footnote', 'quote', 'theorem', 'proof', 'equation'].includes(n.kind) ? 72 : 0;
}

function focusItem(node: PaperNode, x: number, y: number, w: number, maxH: number, font: number): MapItem {
  const title = mapTitle(node, true);
  const kindWidth = ['reference', 'section', 'document'].includes(node.kind) ? 0 : 78;
  const space = w - 61 - 11 * String(node.startLine).length - kindWidth;
  const size = node.kind === 'reference' && /[\u3400-\u9fff]/.test(title) ? font * 1.16 : font;
  const wrapTitle = maxH >= 76 && textWidth(title, size) > space &&
    !['proof', 'footnote', 'quote', 'theorem', 'equation'].includes(node.kind);
  const extra = wrapTitle ? 23 : 0;
  const maxMedia = Math.min(Math.round(maxH) - 60 - extra, mediaHeight(node, w));
  const media = maxMedia >= 36 ? maxMedia : 0;
  const h = media ? media + 60 + extra : Math.min(Math.round(maxH), wrapTitle ? 76 : 64);
  return { x: Math.round(x - w / 2), y: Math.round(y - h / 2), w, h, role: 'focus', node, media,
    lines: wrapTitle ? 2 : 1 };
}

// The underscore is the first segment of the very same SVG stroke.
// Its start is the right edge of the number, independent of glyph widths.
function start(width: number, height: number, focus: MapItem, page: number, pages: number, down = false): MapLayout {
  const x = focus.x + focus.w - (focus.w > 218 ? 32 : 25);
  focus.footer = !!focus.media && (down || visual(focus.node));
  const y = focus.y + (focus.footer ? focus.h - 18 : focus.media ? 28 : Math.round(focus.h / 2) + 6);
  return { width, height, focus, origin: point(x, y), page, pages, items: [focus], dots: [], wires: [] };
}

function neighborhood(graph: PaperGraph, selected: PaperNode) {
  const entries = new Map<string, PaperNode>();
  for (const node of graph.nodes) entries.set(node.id, node);
  const near = new Map<string, Neighbor>();
  const priority = (edge: PaperEdge) => edge.origin === 'inferred' ? 2 : edge.origin === 'explicit' ? 0 : 1;
  for (const edge of graph.edges) {
    const other = edge.from === selected.id ? edge.to : edge.to === selected.id ? edge.from : '';
    if (!other || other === selected.id) continue;
    const node = entries.get(other);
    const prev = near.get(other);
    if (node && (!prev || priority(prev.edge) > priority(edge))) near.set(other, { node, edge });
  }
  const links = Array.from(near.values());
  const references = links.filter(x => x.edge.origin === 'explicit').length;
  // Don't repeat the breadcrumb, or split the formula already displayed in
  // a theorem into a second anonymous object. Always retain named references.
  const ranked = links.filter(({ node, edge }) => {
    if (edge.kind !== 'contains' || !references) return true;
    if (node.kind === 'document' || (node.id === selected.parentId && node.kind === 'section' && references >= 4)) return false;
    return !(node.kind === 'equation' && !node.label && node.mathTex && node.mathTex === selected.mathTex);
  }).sort((a, b) => priority(a.edge) - priority(b.edge));
  return { entries, near, ranked };
}

// Source view uses pairs above and below the selected object. The same
// compact layout also works in a narrow, independently resized editor.
function compact(w: number, h: number, selected: PaperNode, all: Neighbor[], index: number): MapLayout {
  const cols = w >= 252 ? 2 : 1;
  const rows = h >= 232 ? 2 : 1;
  const size = cols * rows, pages = Math.max(1, Math.ceil(all.length / size)), page = wrap(index, pages);
  const shown = all.slice(page * size, (page + 1) * size);
  const max = shown.length ? h - (rows === 2 ? 152 : 80) : h - 14;
  const width = Math.min(384, w - (w < 325 ? 38 : 62));
  const focus = focusItem(selected, w / 2, rows === 1 && shown.length ? (h - 63) / 2 : h / 2,
    width, Math.max(46, max), mapFontSize(w));
  const plan = start(w, h, focus, page, pages, true);
  const pad = clamp((h - focus.h) * .23, 18, 116);
  const split = rows === 2 ? Math.floor(shown.length / 2) : 0;
  const labelH = Math.min(48, Math.max(25, (h - focus.h) / 2 - 22));
  for (let i = 0; i < shown.length; ++i) {
    const { node, edge } = shown[i];
    const above = i < split;
    const count = above ? split : shown.length - split;
    const col = above ? i : i - split;
    const room = w / count - 16;
    const boxW = clamp(textWidth(mapTitle(node, false), mapFontSize(w)) + 16, Math.min(130, room), room);
    const direction = above ? -1 : 1;
    const shift = count === 1 ? direction * w * .12 : direction * (col ? -.055 : .04) * w;
    const x = w * (col + .5) / count + clamp(shift, (boxW - room) / 2, (room - boxW) / 2);
    const anchorY = above ? focus.y : focus.y + focus.h;
    const reach = pad * (count === 1 ? 1 : col === Number(above) ? 1.15 : .82);
    const y = above ? Math.max(labelH + 3, anchorY - reach) : Math.min(h - labelH - 3, anchorY + reach);
    const primary = i === shown.length - 1;
    const tone = edge.origin !== 'inferred' && (i === 0 || primary) ? 'strong' : 'light';
    const src = point(w / 2 + (count > 1 ? (col ? .29 : -.21) : 0) * focus.w, anchorY);
    const dst = point(x, y);
    const path = primary
      ? exitDown(plan, dst)
      : arc(src, dst, true);
    plan.wires.push({ path, tone, edge, primary });
    plan.dots.push(dot(dst, tone));
    plan.items.push({ x: x - boxW / 2, y: above ? y - labelH - 3 : y + 3, w: boxW, h: labelH,
      node, role: 'compact', edge, lines: labelH >= 43 ? 2 : 1 });
  }
  return plan;
}


// Route outside the glass first, even for a solitary neighbor below it.
function exitDown(plan: MapLayout, dst: Point) {
  const { origin, focus } = plan;
  const bend = focus.x + focus.w + 13;
  const y = focus.y + focus.h;
  const gap = dst.y - y;
  const middle = y + gap * .09;
  return lead(origin) + ' C' + [bend - 12, origin.y, bend, origin.y + 5, bend, middle].join(' ') +
    ' C' + [bend, y + gap * .62, dst.x, y + gap * .48, dst.x, dst.y].join(' ');
}

function relations(graph: PaperGraph, selected: PaperNode, w: number, h: number, index: number): MapLayout {
  const { entries, near, ranked } = neighborhood(graph, selected);
  const rows = clamp(Math.floor(h / 126), 1, 4);
  const size = 2 * rows, pages = Math.max(1, Math.ceil(ranked.length / size)), page = wrap(index, pages);
  const shown = ranked.slice(page * size, (page + 1) * size);
  const font = mapFontSize(w);
  const isTitle = selected.kind === 'reference' || selected.kind === 'section';
  const titleWidth = textWidth(mapTitle(selected, true), 1.16 * font) + 65 + String(selected.startLine).length * 11;
  const limit = isTitle ? Math.min(438, w * .385) : 368;
  const width = Math.round(clamp(isTitle ? Math.max(w * .19, titleWidth) : w * .31, 226, limit));
  const left: Neighbor[] = [], right: Neighbor[] = [];
  const leftLimit = selected.kind === 'reference' && shown.length > 1 ? Math.ceil(shown.length / 2) : Math.floor(shown.length / 2);
  // A target referenced here is upstream, a source pointing here is downstream.
  // Balance one-sided stars (e.g. a book cited by many sections) across both sides.
  for (const n of shown) {
    const upstream = n.edge.kind === 'contains' ? n.edge.to === selected.id : n.edge.from === selected.id;
    if (right.length === shown.length - leftLimit || ((upstream || selected.kind === 'reference') && left.length < leftLimit)) left.push(n);
    else right.push(n);
  }
  // Use a second column on large displays for a direct chain of references.
  const upstream = new Map<string, Neighbor>();
  const ids = new Set<string>();
  if (w >= 1080 && left.some(n => n.edge.from === selected.id)) {
    const sources = new Set(left.filter(n => n.edge.from === selected.id).map(n => n.node.id));
    for (const edge of graph.edges) {
      if (!sources.has(edge.from) || upstream.has(edge.from) || edge.origin !== 'explicit' ||
          edge.to === selected.id || ids.has(edge.to) || near.has(edge.to)) continue;
      const node = entries.get(edge.to);
      if (!node) continue;
      upstream.set(edge.from, { node, edge });
      ids.add(edge.to);
      if (upstream.size === sources.size) break;
    }
  }
  const bias = clamp(left.length - right.length, -1, 1) * .032;
  const focus = focusItem(selected, w * (upstream.size ? .591 : .49 + bias), h / 2, width, h - 14, font);
  const plan = start(w, h, focus, page, pages);
  const span = Math.min(258, (h - 48) / Math.max(2.35, left.length, right.length));
  const anchor = point(focus.x, ctr(focus).y);
  const ports = new Map<string, Point>();
  for (const side of [left, right]) {
    const before = side === left;
    const space = before ? focus.x : w - focus.x - focus.w;
    const deep = before && upstream.size > 0;
    side.forEach(({ node, edge }, i) => {
      // Spread the outer rows like a fan. Long labels borrow space
      // from their connectors so small edits don't reshuffle the graph.
      const row = i - (side.length - 1) / 2;
      const sway = clamp((.86 - 68 / span) / 2, 0, .12) * (before ? -1 : 1) * (i % 2 ? -1 : 1);
      const offset = row * (before ? .96 : .86) + sway + (before ? -.025 : .057);
      const rim = deep ? 68 : 36;
      const centerY = Math.round(clamp(h / 2 + span * offset, rim, h - rim));
      const natural = textWidth(mapTitle(node, false), font);
      const fraction = .46 + (before ? -.06 : .04) + (i % 2 ? -.09 : .035);
      const pull = Math.round(deep ? space * (i % 2 ? .431 : .391) :
        clamp(Math.min(space * fraction, space - natural - 24), space * .225, space * .58));
      const col = deep ? pull - 12 : space - pull - 24;
      const dst = point(before ? focus.x - pull : w - space + pull, centerY);
      const primary = !before && i === (focus.footer ? side.length - 1 : 0);
      const tone = edge.origin === 'inferred' ? 'quiet' : (i === 0 || edge.origin === 'explicit') ? 'strong' : 'light';
      const src = before ? anchor : primary ? plan.origin : point(focus.x + focus.w, ctr(focus).y + 8);
      plan.wires.push({ path: arc(src, dst, false, primary), tone, edge, primary });
      plan.dots.push(dot(dst, tone));
      ports.set(node.id, dst);
      const lift = centerY < h / 2 ? -35 : 35;
      plan.items.push({ x: deep ? dst.x : before ? dst.x - col - 10 : dst.x + 10,
        y: centerY - 31 + (deep ? lift : 0), w: col, h: 62,
        align: before && !deep ? 'right' : 'left', node, role: 'neighbor', edge, lines: 2 });
      const parent = upstream.get(node.id);
      if (parent) {
        const y = centerY + (centerY < h / 2 ? -1 : 1) * Math.min(30, Math.floor(span * .18));
        const mark = point(Math.round(space * (i % 2 ? .34 : .385)), y);
        const x = 14;
        plan.items.push({ x, y: y - 31, w: mark.x - x - 10, h: 62, lines: 2, align: 'right', role: 'neighbor', ...parent });
        plan.wires.push({ path: arc(mark, dst), tone: 'light', edge: parent.edge });
        plan.dots.push(dot(mark, 'light'));
      }
    });
  }
  if (left.length) plan.dots.push(dot(anchor, 'strong', true));
  // Only add second-hop context with explicit, visible evidence. Reserve two
  // independent lanes, leaving the primary network and card unobstructed.
  if (focus.y < 122 || !ports.size || shown.length > 6 || upstream.size) return plan;
  const slots = new Map<string, Neighbor & { src: Point; before: boolean; above: boolean }>();
  for (const edge of graph.edges) {
    if (edge.origin !== 'explicit') continue;
    if (selected.kind === 'reference' && edge.kind !== 'cite' && edge.kind !== 'crossref') continue;
    const flip = ports.has(edge.to);
    const src = ports.get(flip ? edge.to : edge.from);
    const node = entries.get(flip ? edge.from : edge.to);
    if (!src || !node || node.id === selected.id || near.has(node.id) || ids.has(node.id)) continue;
    const before = src.x < focus.x;
    const first = src.y <= h / 2 ? 'top' : 'bottom';
    const key = (slot: string) => (before ? 'l-' : 'r-') + slot;
    // Give each citing section a chance to occupy the closest upper/lower
    // lane. Reusing the opposite lane prematurely crosses unrelated branches.
    const both = before ? left.length > 1 : right.length > 1;
    const slot = !both && slots.has(key(first)) ? (first === 'top' ? 'bottom' : 'top') : first;
    if (slots.has(key(slot))) continue;
    slots.set(key(slot), { src, node, edge, before, above: slot === 'top' });
    ids.add(node.id);
    if (slots.size === 4) break;
  }
  const margin = Math.max(0, Math.min(...[...ports.values()].map(p =>
    (p.x < focus.x ? focus.x - p.x : p.x - focus.x - width))) - 24);
  const extent = width / 2 + Math.min(margin * .8, 132);
  const mid = ctr(focus).x;
  for (const { src, before, above, node, edge } of slots.values()) {
    const shared = slots.has((before ? 'r-' : 'l-') + (above ? 'top' : 'bottom'));
    const room = shared ? extent - 18 : 2 * extent - 12;
    const size = Math.min(room, textWidth(mapTitle(node, false), font * .89) + 6);
    const delta = shared ? extent * .56 : extent * (above ? .38 : .16);
    const center = mid + (before ? -1 : 1) * clamp(delta, shared ? size / 2 + 9 : 0, extent - size / 2);
    const x = center - size / 2;
    const rise = Math.round(focus.y * (before ? .34 : .51));
    const y = above ? rise : h - rise;
    const dst = point(before ? x - 8 : x + size + 8, y);
    plan.items.push({ x, y: y - 25, w: size, h: 50, lines: 2,
      align: before ? 'left' : 'right', role: 'context', node, edge });
    plan.dots.push(dot(dst, 'quiet'));
    plan.wires.push({ path: arc(src, dst), tone: 'quiet', edge });
  }
  // A book can be cited on both sides. Join the two actual citations at
  // that title, never create a book-to-book edge from shared context.
  if (selected.kind === 'reference') {
    const books = new Map(plan.items.filter(r => r.role === 'context' && r.node.kind === 'reference')
      .map(r => [r.node.id, r] as const));
    for (const edge of graph.edges) {
      if (edge.kind !== 'cite' || edge.origin !== 'explicit') continue;
      const src = ports.get(edge.from), book = books.get(edge.to);
      if (!book || !src) continue;
      const left = src.x < focus.x;
      if (slots.has((left ? 'l-' : 'r-') + (book.y < h / 2 ? 'top' : 'bottom'))) continue;
      const bend = left ? focus.x - 42 : focus.x + focus.w + 42;
      const dst = point(left ? book.x - 8 : book.x + book.w + 8, ctr(book).y);
      plan.dots.push(dot(dst, 'quiet'));
      plan.wires.push({ path: 'M' + pos(src) + ' C' + [bend, src.y, bend, dst.y, dst.x, dst.y].join(' '),
        tone: 'quiet', edge });
      books.delete(edge.to);
      if (!books.size) break;
    }
  }
  return plan;
}

// On a narrow portrait canvas the spine runs down the trailing edge.
// The selected object's underscore joins it directly.
function portrait(w: number, h: number, selected: PaperNode, page: number, pages: number,
  visible: PaperNode[], owner: PaperNode, children: Map<string, PaperNode[]>) {
  const axis = w - Math.round(clamp(w * .065, 17, 42));
  const width = Math.min(410, axis - Math.round(w * .17));
  const header = owner === selected ? 0 : textWidth(mapTitle(owner, false), 18) > width - 4 ? 53 : 38;
  const rest = visible.length - 1;
  const maxH = Math.min(h - header - 46 - 56 * rest, Math.max(110, h * .49));
  const focus = focusItem(selected, axis - w * .12 - width / 2, 0, width, maxH, mapFontSize(w));
  const activeH = focus.h + header;
  const gap = Math.min(129, (h - activeH - 24) / Math.max(rest, 1));
  const startY = (h - activeH - gap * rest) / 2;
  const index = visible.indexOf(owner);
  focus.y = Math.round(startY + gap * index + header);
  const plan = start(w, h, focus, page, pages);
  plan.wires.push({ path: 'M' + axis + ' 4 V' + (h - 4), tone: 'strong', spine: true });
  let images = 0;
  for (const [i, node] of visible.entries()) {
    const active = node === owner;
    const middle = active ? ctr(focus).y : startY + gap * (i + .5) + (i > index ? activeH - gap : 0);
    const y = Math.round(middle);
    const joint = point(axis, y);
    plan.dots.push(dot(joint, 'strong', active));
    if (active) {
      plan.wires.push({ path: arc(plan.origin, joint, false, true), tone: 'strong', primary: true,
        from: selected.id, to: node.id });
      if (header) plan.items.push({ x: focus.x, y: focus.y - header, w: focus.w - 4, h: header - 6,
        node, role: 'heading', align: 'right', lines: header > 38 ? 2 : 1 });
      continue;
    }
    const leaf = children.get(node.id)?.find(visual);
    const end = axis - Math.round(w * (i % 2 ? .11 : .17));
    const titleWidth = textWidth(mapTitle(node, false), 17);
    const thumbW = Math.floor(Math.min(202, w * .47, end - 34 - titleWidth / 1.9));
    const wrapped = !!leaf && textWidth(mapTitle(leaf, false), 14.4) + 48 > thumbW;
    const caption = wrapped ? 45 : 26;
    const media = Math.floor(gap - 15 - caption);
    const thumb = leaf && thumbW >= 124 && images < 3 && media >= 39 ? thumbW : 0;
    const left = thumb ? thumb + 26 : 12;
    const dy = (i % 2 ? 1 : -1) * Math.min(10, Math.max(0, gap / 2 - 27));
    const head = point(end, y + dy);
    plan.wires.push({ path: arc(joint, head), tone: 'light', from: node.id, to: thumb ? leaf?.id : node.id });
    plan.items.push({ x: left, y: head.y - 25, w: end - left - 8, h: 50, lines: 2,
      node, role: 'heading', align: 'right' });
    if (leaf && thumb) {
      plan.items.push({ x: 10, y: y - (media + caption) / 2, w: thumb, h: media + caption,
        node: leaf, role: 'branch', media, lines: wrapped ? 2 : 1 });
      images++;
    }
  }
  return plan;
}

// Chapters share a spine in source order. Keep the selected chapter in every
// window, so switching pages never silently changes the object under review.
function overview(graph: PaperGraph, selected: PaperNode, w: number, h: number, index: number): MapLayout {
  const owners = new Map<string, PaperNode>();
  const roots: PaperNode[] = [];
  const children = new Map<string, PaperNode[]>();
  for (const node of graph.nodes) {
    const parent = node.parentId && owners.get(node.parentId);
    if (node.kind === 'section' && !parent) roots.push(node);
    const owner = parent || (node.kind === 'section' ? node : undefined);
    if (!owner) continue;
    owners.set(node.id, owner);
    if (node.id === owner.id || node.id === selected.id) continue;
    if (!children.has(owner.id)) children.set(owner.id, []);
    children.get(owner.id)!.push(node);
  }
  if (!roots.length) {
    const root = graph.nodes[0];
    const top = graph.nodes.filter(n => n !== root && (!n.parentId || n.parentId === root.id));
    roots.push(...top);
    for (const n of top) owners.set(n.id, n);
  }
  // A bibliography record has no structural chapter. Display its own marker
  // instead of silently assigning it to the first chapter that cites it.
  const owner = owners.get(selected.id) || selected;
  const rank = roots.indexOf(owner);
  const others = roots.filter(n => n !== owner);
  const vertical = w < 660 && h >= Math.max(316, w * .76);
  const pad = Math.min(36, Math.round(w * .025));
  const minChapter = Math.max(144, ...roots.slice(0, 12).map(r =>
    Math.min(330, Math.ceil((textWidth(mapTitle(r, false), 17) / 2 + 48) / .83))));
  const nonActive = w - pad * 2 - Math.min(452, w * .4);
  const maxSlots = vertical ? clamp(Math.floor((h - 188) / 85) + 1, 2, 9)
    : clamp(Math.floor(Math.min((w - 82) / 212, nonActive / minChapter + 1)), 2, 7);
  const perPage = maxSlots - 1;
  const pages = Math.max(1, Math.ceil(others.length / perPage));
  const offset = clamp(Math.floor(Math.max(0, rank) / perPage), 0, pages - 1);
  const page = wrap(index + offset, pages);
  const visible = others.slice(page * perPage, (page + 1) * perPage);
  visible.splice(clamp(rank - page * perPage, 0, visible.length), 0, owner);
  if (vertical) return portrait(w, h, selected, page, pages, visible, owner, children);

  const step = (w - pad * 2) / visible.length;
  const active = Math.floor(visible.length === 1 ? w - 2 * pad
    : Math.min(452, Math.max(w * .4, w / visible.length + 28), w - pad * 2 - 128 * (visible.length - 1)));
  const normal = (w - pad * 2 - active) / Math.max(visible.length - 1, 1);
  const rankHere = visible.indexOf(owner);
  const x = pad + normal * rankHere + active / 2;
  const axis = Math.floor(h * (h >= 395 ? .56 : .62));
  const font = mapFontSize(w);
  const heading = (parent: PaperNode, colW: number, cx: number): MapItem => {
    const natural = textWidth(mapTitle(parent, false), 1.14 * font);
    const w = Math.min(natural, colW - 44);
    const wrap = w < natural && axis >= 185;
    const height = wrap ? 48 : 32;
    return { node: parent, role: 'heading', x: cx - w / 2, y: axis - 10 - height,
      w, h: height, lines: wrap ? 2 : 1 };
  };
  const top = selected === owner ? axis : heading(owner, active, x).y;
  const width = Math.min(384, active - 36);
  const minGap = selected === owner ? 55 : 22;
  // On a short second display reserve the image before expanding its stem.
  const axisGap = Math.max(minGap, Math.min(74, Math.ceil(h * .14)));
  const maxH = Math.max(42, top - (visual(selected) && top < 192 ? 16 : axisGap) - 10);
  const focus = focusItem(selected, x, 0, width, maxH, font);
  const gap = Math.min(86, Math.max(minGap, (top - focus.h) * .63));
  focus.y = Math.max(2, Math.round(top - gap - focus.h));
  const plan = start(w, h, focus, page, pages, true);
  plan.wires.push({ path: 'M' + pad / 2 + ' ' + axis + ' H' + (w - pad / 2), tone: 'strong', spine: true });

  let colX = pad;
  let mediaCount = 0;
  let singleBranches = 0;
  for (const [slot, parent] of visible.entries()) {
    const isOwner = parent === owner;
    const colW = isOwner ? active : normal;
    const branchX = colX + colW / 2;
    const cx = Math.round(branchX + clamp((pad + step * (slot + .5) - branchX) * .49,
      -colW * .085, colW * .085));
    colX += colW;
    const joint = point(cx, axis);
    const title = heading(parent, colW - 2 * Math.abs(cx - branchX), cx);
    plan.dots.push(dot(joint, 'strong', isOwner));
    if (parent !== selected) plan.items.push(title);
    // Continue all the way to the spine. The last turn uses a dedicated
    // strip beside the heading, then runs through the space under its ink.
    const turn = (side: number, lift = 13) => point(cx + side * (title.w / 2 + 16), axis - lift);
    const arrive = (p: Point, side: number, reach: number, drop: number) => ' C' +
      [p.x - side * reach, p.y + drop, cx + side * 16, axis - 6, cx, axis].join(' ');
    if (isOwner) {
      const bend = focus.x + focus.w + 16;
      const { origin } = plan;
      const p = turn(1, 10);
      const edge = Math.max(12, (axis - origin.y) * .26);
      const path = parent === selected ? exitDown(plan, joint) : lead(origin) +
        ' C' + [bend, origin.y, bend, origin.y + edge * .5, bend, origin.y + edge].join(' ') +
        ' C' + [bend, origin.y + edge * 2, p.x + 36, p.y - 8, p.x, p.y].join(' ') + arrive(p, 1, 18, 4);
      plan.wires.push({ path, primary: true, tone: 'strong', from: selected.id, to: parent.id });
    }
    const descendants = children.get(parent.id);
    if (!descendants?.length) continue;
    const images = descendants.filter(visual);
    const choices = images.length ? images : descendants;
    const count = isOwner || h < 364 ? 1 : Math.min(choices.length, 2);
    // Balance occupied branches, not chapter indices. The selected object
    // already occupies the upper lane and empty chapters use neither lane.
    if (!isOwner && count === 1) singleBranches++;
    const upper = !isOwner && (count > 1 || singleBranches % 2 === 0);
    for (let i = 0; i < count; ++i) {
      const node = choices[i];
      const above = upper && !i;
      const from = above ? title.y : axis;
      const room = above ? from : h - from;
      if (room < 64) continue;
      const w = Math.min(232, Math.round(colW) - 25);
      const measured = textWidth(mapTitle(node, false), font * .9);
      const lines = clamp(Math.ceil(measured / Math.max(1, w - 55)), 1, 3);
      const labelHeight = 32 + (lines - 1) * 22;
      const thumb = Math.floor(Math.min(135, (room - 36) * .6, w * .55, room - labelHeight - 18));
      const media = visual(node) && (!visual(selected) || focus.media) && mediaCount < 3 && thumb > 46 ? thumb : 0;
      if (media) mediaCount++;
      const rows = media ? lines : room >= 84 ? lines : Math.min(lines, 2);
      const height = media ? labelHeight + media : rows === 3 ? 72 : 48;
      const distance = clamp((room - height) * (isOwner ? .5 : slot % 2 ? .64 : .43), 8, 108);
      const direction = slot % 2 ? -1 : 1;
      const dx = Math.min(colW * .16, (colW - w) / 2 - 3) * (above ? direction : -direction);
      const end = from + (above ? -1 : 1) * distance;
      const tip = point(branchX + dx, end);
      const p = turn(direction);
      const gate = p.x + direction * 3;
      const path = above ? 'M' + pos(tip) + ' C' +
        [tip.x, end + distance * .54, gate, from - distance * .31, gate, from + 4].join(' ') +
        ' C' + [gate, p.y - 12, p.x + direction * 3, p.y - 6.75, p.x, p.y].join(' ') +
        arrive(p, direction, 6, 13.5) : arc(joint, tip, true);
      plan.wires.push({ path, tone: 'light', from: parent.id, to: node.id });
      plan.items.push({ x: branchX + dx - w / 2, y: above ? end - height : end, w, h: height,
        node, role: 'branch', media, lines: rows });
    }
  }
  return plan;
}

export function layoutScene(graph: PaperGraph, selected: PaperNode, level: PaperLevel,
  width: number, height: number, page: number): MapLayout {
  const w = Math.round(width), h = Math.round(height) - 26;
  const plan = level === 'overview' && ((w >= 420 && h >= 210) || (w >= 250 && h >= 316)) ? overview(graph, selected, w, h, page)
    : level === 'relations' && w >= 660 ? relations(graph, selected, w, h, page)
    : compact(w, h, selected, neighborhood(graph, selected).ranked, page);
  if (!plan.wires.length) plan.wires.push({ path: lead(plan.origin), primary: true, tone: 'strong' });
  return plan;
}
