import type { TikzPathObj, TikzPoint } from './tikzWorkbench';

interface Field {
  owner: number;
  key: 'x' | 'y' | 'r' | 'label';
  from: number;
  to: number;
  value: number | string;
}
interface Original { raw: string; fields: Field[]; initial: string }
const original = Symbol('tikzSource');

export interface TikzScene {
  points: TikzPoint[];
  paths: TikzPathObj[];
  is3d: boolean;
  projAz: number;
  projEl: number;
  showGrid: boolean;
  readOnly?: boolean;
  [original]?: Original;
}

const limit = 131072;
const start = /^\s*\\begin\s*\{tikzpicture\}/;
const stop = /\\end\s*\{tikzpicture\}\s*$/;
const decimal = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)';
const name = '[A-Za-z][A-Za-z0-9_-]*';
const xy = `\\(\\s*(${decimal})\\s*,\\s*(${decimal})\\s*\\)`;
const coordinate = new RegExp(`\\\\coordinate\\s*\\((${name})\\)\\s*at\\s*${xy}\\s*;`, 'dy');
const fill = new RegExp(`\\\\fill\\s*\\((${name})\\)\\s*circle\\s*\\(${decimal}pt\\)\\s*;`, 'y');
const label = new RegExp(`\\\\node\\s*(?:\\[xshift=(${decimal})pt,\\s*yshift=(${decimal})pt\\])?\\s*at\\s*\\((${name})\\)\\s*\\{\\$([^$%\\n\\r]{1,240})\\$\\}\\s*;`, 'dy');
const draw = /\\draw\s*(?:\[([^\[\]{}\\%]*)\]\s*)?/y;
const segment = new RegExp(`\\((${name})\\)\\s*--\\s*\\((${name})\\)\\s*;`, 'y');
const circle = new RegExp(`${xy}\\s*circle\\s*\\(\\s*(${decimal})\\s*\\)\\s*;`, 'dy');
const grid = /\\draw\[very thin, gray!25\] \(-3,-2\) grid \(3,2\);/y;
const trivia = /(?:\s+|%[^\r\n]*)+/y;
const styles = /\[([^\[\]{}\\%]*)\]/y;

// Manual source edits are explicit. Reject truncated or multiple pictures
// and declarations escaping the picture boundary, without ever expanding TeX.
export function completeTikzPicture(raw: string): boolean {
  if (raw.length > limit || /[\0]|\^\^/.test(raw)) return false;
  const s = raw.replace(/\\[^\r\n]|%[^\r\n]*/g, m => m.startsWith('%') ? '' : m);
  const open = start.exec(s), close = stop.exec(s);
  if (!open || !close || open[0].length > close.index) return false;
  let slash = close.index;
  while (slash && s[slash - 1] === '\\') slash--;
  if ((close.index - slash) % 2) return false;
  let depth = 0;
  const body = s.slice(open[0].length, close.index);
  const env: string[] = [];
  for (const m of body.matchAll(/\\(?:([a-zA-Z@]+)|[^\r\n])|[{}]/g)) {
    if (m[0] === '{') { if (++depth > 80) return false; }
    else if (m[0] === '}') { if (--depth < 0) return false; }
    else if (m[1] === 'begin' || m[1] === 'end') {
      const value = /^\s*\{([a-zA-Z*@]+)\}/.exec(body.slice(m.index! + m[0].length))?.[1];
      if (!value || /^(?:tikzpicture|document|filecontents\*?|verbatim\*?)$/.test(value)) return false;
      if (m[1] === 'begin') {
        if (env.length >= 64) return false;
        env.push(value);
      } else if (env.pop() !== value) return false;
    } else if (/^(?:verb|Verb|catcode|openout|write|input|include|endinput|read|directlua|latelua|csname|documentclass|usepackage)$/.test(m[1])) return false;
  }
  return depth === 0 && !env.length;
}

function simpleMath(value: string) {
  if (!/^[\p{L}\p{N} _+{}^.,'()=-]+$/u.test(value)) return false;
  let depth = 0;
  for (const c of value) {
    if (c === '{') depth++;
    if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

function capture(raw: string, scene: TikzScene, fields: Field[]) {
  scene[original] = { raw, fields, initial: JSON.stringify(scene) };
  return scene;
}

// Parse the entire body or decline the entire canvas. An unrecognized command,
// coordinate transform or unit can change every position in the picture.
export function parseExistingTikz(raw: string): TikzScene {
  const blank = (): TikzScene => ({ points: [], paths: [], is3d: false, projAz: 35, projEl: 25, showGrid: false });
  const locked = () => capture(raw, { ...blank(), readOnly: true }, []);
  if (!completeTikzPicture(raw)) return locked();
  const scene = blank(), fields: Field[] = [];
  const points = new Map<string, number>();
  const end = stop.exec(raw)?.index;
  const open = start.exec(raw);
  if (end === undefined || !open) return locked();
  let at = open[0].length;
  const take = (re: RegExp) => {
    re.lastIndex = at;
    const match = re.exec(raw);
    if (match) at = re.lastIndex;
    return match;
  };
  const record = (match: RegExpExecArray, group: number, owner: number, key: Field['key']) => {
    const [from, to] = match.indices![group];
    const value = key === 'label' ? match[group] : Number(match[group]);
    fields.push({ from, to, owner, key, value });
    return typeof value === 'string' || Number.isFinite(value) && Math.abs(value) <= 10000;
  };
  take(trivia);
  const opts = take(styles)?.[1];
  if (opts && opts.split(',').some(s => !/^(?:scale\s*=\s*(?:\d+\.?\d*|\.\d+)|line (?:cap|join)\s*=\s*round)$/.test(s.trim()))) return locked();
  while (at < end) {
    take(trivia);
    if (at === end) break;
    if (scene.points.length + scene.paths.length >= 256 || at > end) return locked();
    if (take(grid)) {
      if (scene.showGrid) return locked();
      scene.showGrid = true;
      continue;
    }
    const pt = take(coordinate);
    if (pt) {
      const owner = scene.points.length;
      if (points.has(pt[1]) || !record(pt, 2, owner, 'x') || !record(pt, 3, owner, 'y')) return locked();
      points.set(pt[1], owner);
      scene.points.push({ id: `pt_${owner + 1}`, name: pt[1], x: Number(pt[2]), y: Number(pt[3]), label: '', labelDx: 0, labelDy: 0 });
      continue;
    }
    const dot = take(fill);
    if (dot) {
      if (!points.has(dot[1])) return locked();
      continue;
    }
    const text = take(label);
    if (text) {
      const owner = points.get(text[3]);
      if (owner === undefined || scene.points[owner].label || !simpleMath(text[4])) return locked();
      record(text, 4, owner, 'label');
      const dx = Number(text[1] || 0), dy = Number(text[2] || 0);
      if (!Number.isFinite(dx + dy)) return locked();
      Object.assign(scene.points[owner], { label: text[4], labelDx: dx, labelDy: dy });
      continue;
    }
    const cmd = take(draw);
    if (!cmd) return locked();
    const options = cmd[1]?.split(',').map(s => s.trim()) ?? [];
    if (options.some(s => !/^(?:<?->|dashed|dotted|solid|thick|thin|name path=[a-zA-Z0-9_-]+|red|blue|gray|black)$/.test(s))) return locked();
    const style = {
      id: `p_${scene.paths.length + 1}`,
      arrow: options.includes('<->') ? '<->' : options.includes('->') ? '->' : 'none',
      dash: options.includes('dashed') ? 'dashed' : options.includes('dotted') ? 'dotted' : 'solid',
    } as const;
    const pair = take(segment);
    if (pair) {
      const a = points.get(pair[1]), b = points.get(pair[2]);
      if (a === undefined || b === undefined) return locked();
      scene.paths.push({ ...style, kind: 'segment', fromId: scene.points[a].id, toId: scene.points[b].id });
      continue;
    }
    const c = take(circle);
    if (!c || !record(c, 3, scene.paths.length, 'r') || Number(c[3]) <= 0 ||
        ![c[1], c[2]].every(v => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 10000)) return locked();
    scene.paths.push({ ...style, kind: 'circle', cx: Number(c[1]), cy: Number(c[2]), r: Number(c[3]) });
  }
  return fields.length ? capture(raw, scene, fields) : locked();
}

export function reviseTikz(scene: TikzScene): string | undefined {
  const source = scene[original];
  if (!source) return;
  const desired = JSON.stringify(scene);
  if (source.initial === desired) return source.raw;
  let at = 0, result = '';
  for (const field of source.fields) {
    const { key, owner, from, to } = field;
    const value = key === 'r' ? scene.paths[owner]?.r : scene.points[owner]?.[key];
    if (value === field.value) continue;
    if (value === undefined || (key === 'label' ? typeof value !== 'string' || !simpleMath(value)
      : !Number.isFinite(value) || !/^[+-]?\d+\.?\d*$/.test(String(value)))) throw Error('Unsafe TikZ field');
    result += source.raw.slice(at, from) + value;
    at = to;
  }
  result += source.raw.slice(at);
  // Reject shape changes, missing references or a field that re-parses into
  // a different value. Never fall back to the new-picture formatter.
  if (!at || JSON.stringify(parseExistingTikz(result)) !== desired) throw Error('Unsafe TikZ edit');
  return result;
}
