import type { Text } from '@codemirror/state';
import type { DiffHunk } from './hunkDiff';

// A live file notification already has a line diff. Follow unchanged text
// without rescanning it, and retire the hint when its line was replaced.
export function remapEdit(edit: { line: number; col: number } | null, hunks: DiffHunk[]) {
  if (!edit) return null;
  const index = edit.line - 1;
  let shift = 0;
  for (const h of hunks) {
    if (index < h.baseFromIdx) break;
    if (index < h.baseToIdx) return null;
    shift += h.nextCount - h.baseCount;
  }
  return shift ? { line: edit.line + shift, col: edit.col } : edit;
}

// A location hint only. Disk identity and version restore always use the actual SHA-256.
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; ++i) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function hint(text: string): string {
  text = text.trim();
  return text ? text.length.toString(36) + '.' + hash(text).toString(36) : '-';
}

// Used only for a displaced selection in a live Reading Trail. Longer spans
// collapse to a cursor rather than retaining text or selecting a changed block.
export function selectionHint(doc: Text, start: number, end: number): string | undefined {
  const length = Math.abs(start - end);
  return length > 4096 ? undefined : length + '.' + hash(doc.sliceString(Math.min(start, end), Math.max(start, end)));
}

// Use the existing article / Paper Map index only if the caller has it. No
// parsing, source text, expanded macros or graph snapshots enter the store.
export interface WritingStructure {
  filePath: string;
  sections?: readonly { filePath: string; line: number; endLine: number; level: number; title: string }[];
  objects?: readonly { filePath: string; startLine: number; endLine: number; label: string }[];
}

const fileKey = (path: string) => /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\//g, '\\').toLowerCase() : path;

function context(structure: WritingStructure, line: number): [string, string] {
  const file = fileKey(structure.filePath);
  let section = '', level = -1, label = '', span = Infinity;
  for (const s of structure.sections ?? []) {
    if (line >= s.line && line <= s.endLine && s.level > level && fileKey(s.filePath) === file) {
      section = s.title;
      level = s.level;
    }
  }
  for (const o of structure.objects ?? []) {
    const length = o.endLine - o.startLine;
    if (!o.label || length > span || line < o.startLine || line > o.endLine || fileKey(o.filePath) !== file) continue;
    label = length === span && label !== o.label ? '' : o.label;
    span = length;
  }
  if (label && structure.objects) {
    let found = false;
    for (const o of structure.objects) if (o.label === label && fileKey(o.filePath) === file) {
      if (found) { label = ''; break; }
      found = true;
    }
  }
  return [section ? hint(section) : '', label ? hint(label) : ''];
}

export function lineAnchor(doc: Text, line: number, structure?: WritingStructure): string {
  if (!Number.isSafeInteger(line) || line < 1 || line > doc.lines) return '';
  const at = (n: number) => n < 1 || n > doc.lines ? '' : hint(doc.line(n).text);
  const prev = at(line - 1), next = at(line + 1);
  const tokens = [prev === '-' ? at(line - 2) : prev, at(line), next === '-' ? at(line + 2) : next];
  if (structure?.filePath) tokens.push(hint(fileKey(structure.filePath)), ...context(structure, line));
  return tokens.join(':');
}

export function relocateLines(doc: Text, ...anchors: (string | undefined)[]): number[] {
  return relocateWithStructure(doc, undefined, ...anchors);
}

// Require two non-empty lines, or a unique object label and an exact row. A
// rewritten paragraph surrounded by unchanged text wins over its old wording
// pasted elsewhere. Two equally supported locations are deliberately unresolved.
export function relocateWithStructure(doc: Text, structure: WritingStructure | undefined,
  ...anchors: (string | undefined)[]): number[] {
  const path = structure?.filePath ? hint(fileKey(structure.filePath)) : '';
  const locations = anchors.map(anchor => ({ tokens: anchor?.split(':') ?? [], best: 0, line: 0, checks: 0 }));
  const active = locations.filter(({tokens: t}) => t[1] && (!t[3] || t[3] === path));
  if (!active.length) return anchors.map(() => 0);
  // Restrict hashing to plausible line lengths. Reuse the actual key strings
  // and visit only matching buckets, even for 64 points in a single chapter.
  const lengths = new Map<number, Map<number, string>>();
  const byCenter = new Map<string, typeof active>(), byLeft = new Map<string, typeof active>();
  for (const item of active) {
    for (const token of item.tokens.slice(0, 3)) {
      if (!token || token === '-') continue;
      const [length, digest] = token.split('.').map(t => parseInt(t, 36));
      if (!lengths.has(length)) lengths.set(length, new Map());
      lengths.get(length)!.set(digest, token);
    }
    const add = (map: typeof byCenter, token: string) => {
      if (!token || token === '-') return;
      if (!map.has(token)) map.set(token, []);
      map.get(token)!.push(item);
    };
    add(byCenter, item.tokens[1]);
    add(byLeft, item.tokens[0]);
  }
  const it = doc.iterLines();
  const next = () => {
    if (it.next().done) return '';
    const text = it.value.trim();
    if (!text) return '-';
    return lengths.get(text.length)?.get(hash(text)) ?? '?';
  };
  const scoreAt = (item: typeof active[number], n: number, score: number) => {
    const section = item.tokens[4], label = item.tokens[5];
    if (structure && (section || label)) {
      if (++item.checks > 32) { item.line = 0; return; }
      const [chapter, object] = context(structure, n);
      if (!score && (!label || label !== object)) return;
      // A uniquely labelled object with both neighbours intact outranks a
      // verbatim three-line copy under another key, even in the old chapter.
      if (label && label === object) score += score >= 5 ? 5 : 2;
      if (section && section === chapter) score++;
    }
    if (score > item.best) { item.line = n; item.best = score; }
    else if (score === item.best) item.line = 0;
  };
  let prev2 = '', prev = '', current = next(), after = next();
  for (let n = 1; n <= doc.lines; ++n) {
    const after2 = next(), left = prev === '-' ? prev2 : prev, right = after === '-' ? after2 : after;
    const exact = byCenter.get(current), rewritten = byLeft.get(left);
    if (exact) for (const item of exact) {
      const a = left && left !== '-' && left === item.tokens[0];
      const c = right && right !== '-' && right === item.tokens[2];
      if (a || c || item.tokens[5]) scoreAt(item, n, a && c ? 8 : a || c ? 4 : 0);
    }
    if (rewritten && right && right !== '-') for (const item of rewritten) {
      if ((current !== item.tokens[1] || current === '-') && item.tokens[2] === right) scoreAt(item, n, 5);
    }
    prev2 = prev; prev = current; current = after; after = after2;
  }
  return locations.map(({ line }) => line);
}
