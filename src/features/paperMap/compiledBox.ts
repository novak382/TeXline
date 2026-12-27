import { dirnamePath, normalizePathForCompare } from '../../bridge/platform';
import type { PaperNode } from './types';

export interface TypesetBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  caption?: boolean;
}

interface Box extends TypesetBox { line: number; vertical: boolean }

// TeX records scaled points from the top-left, PDF.js viewports use big points.
const sp = 72 / 72.27 / 65536;

function inputPath(filename: string, root: string): string {
  let path = root.startsWith('/') ? filename : normalizePathForCompare(filename);
  if (!/^(?:[a-z]:\/|\/)/.test(path)) path = normalizePathForCompare(dirnamePath(root)) + '/' + path;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') {
      if (parts.length <= 1) return '';
      parts.pop();
    } else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function choose(node: PaperNode, boxes: Box[]): TypesetBox | undefined {
  if (!boxes.length || boxes.some(b => b.page !== boxes[0].page)) return;
  // SyncTeX coordinates do not encode the surrounding graphic transform.
  if (/^sideways/.test(node.env || '') || /\\(?:rotatebox|scalebox|resizebox|reflectbox|adjustbox)\b/.test(node.snippet || '')) return;
  const ends = new Set<number>();
  const captions = new Set<number>();
  const wrappers = new Set<number>();
  const lines = (node.snippet ?? '').split('\n');
  const chemistry = /\\(?:ce|chemfig|ch|schemestart)\b/.test(node.snippet ?? '');
  for (let i = 0; i < lines.length; ++i) {
    const line = lines[i].replace(/(?<!\\)%.*/, '');
    if (/\\end\s*\{(?:tikzpicture|circuitikz|pgfpicture|picture|pspicture\*?|tabular\*?|tabularx|tabulary|tblr|NiceTabular\*?|array)\}/.test(line)
        || (chemistry && /\\(?:\]|end\s*\{equation\*?\})/.test(line)))
      ends.add(node.startLine + i);
    if (/\\caption(?:of)?\*?(?![a-zA-Z])/.test(line)) captions.add(node.startLine + i);
    if (/\\end\s*\{(?:threeparttable|ThreePartTable)\}/.test(line)) wrappers.add(node.startLine + i);
  }
  // A complete float has a vertical box on the \end line. Its contents
  // include the caption and may occupy only one of two newspaper columns.
  const floats = /^(?:(?:sideways|wrap)?(?:figure|table)|scheme)\*?$/.test(node.env || '');
  const outer = floats ? boxes.find(b => b.vertical && b.line === node.endLine) : undefined;
  const inside = (b: Box) => !outer || b.x >= outer.x - 1 && b.y >= outer.y - 1 &&
    b.x + b.width <= outer.x + outer.width + 1 && b.y + b.height <= outer.y + outer.height + 1;
  if (outer && boxes.some(b => b.vertical && b.line === node.endLine && !inside(b))) return;
  // The box immediately outside a picture/tabular environment retains
  // its TeX extent, even when SyncTeX "view" resolves to a tiny tick label.
  const inner = boxes.filter(b => ends.has(b.line) && inside(b) && b !== outer &&
    (!outer || !b.vertical || b.line !== node.endLine));
  const match = inner[0];
  const panels = /\\(?:includegraphics|includesvg|subfloat|subcaptionbox|begin\s*\{sub(?:figure|table)\})/.test(node.snippet || '');
  // A subfloat's closing line can carry its own complete vertical box,
  // including a subcaption. It is usable only if no sibling shares that line.
  if (ends.size === 1 && !outer && /^\s*\\(?:subfloat|subcaptionbox)\b/.test(node.snippet || '')) {
    const panel = inner.find(b => b.vertical && b.line === node.endLine && b.height > 20);
    if (panel && inner.every(b => b.x >= panel.x - 1 && b.y >= panel.y - 1 &&
        b.x + b.width <= panel.x + panel.width + 1 && b.y + b.height <= panel.y + panel.height + 1))
      return { ...panel, caption: true };
    return;
  }
  // Table notes live *outside* tabular. Trimming to its bounds would lose the
  // explanation for a significance marker or other qualification.
  const notes = node.kind === 'table' && /\\(?:begin\s*\{(?:tablenotes|TableNotes)\}|tnote\b|insertTableNotes\b)/.test(node.snippet || '');
  if (notes) {
    const wrapper = wrappers.size === 1 && boxes.find(b => b.vertical && wrappers.has(b.line) && inside(b) &&
      (!match || b.height > match.height && b.width >= match.width - 1));
    const whole = wrapper || outer;
    return whole && { ...whole, caption: !!captions.size };
  }
  if (match && !panels && ends.size === 1 && (!outer || match.height >= outer.height * .45 || chemistry) &&
      (match.height >= 20 || node.kind === 'table' || chemistry) &&
      !inner.some(b => b.height > 15 && (b.y + b.height < match.y - 2 || b.y > match.y + match.height + 2 ||
        b.x + b.width < match.x - 2 || b.x > match.x + match.width + 2))) return match;
  if (!outer) return;
  // Remove only a clearly separate caption row. Mixed or multi-panel
  // drawings otherwise retain their complete float rather than one panel.
  if (captions.size === 1 && node.startLine !== node.endLine && (!panels || node.images?.length === 1)) {
    const content = boxes.filter(b => !b.vertical && inside(b) && !captions.has(b.line));
    const body = content[0];
    if (body && body.height >= outer.height * .5 && content.every(b =>
      b.x >= body.x - 1 && b.y >= body.y - 1 && b.x + b.width <= body.x + body.width + 1 &&
      b.y + b.height <= body.y + body.height + 1)) return body;
  }
  return { ...outer, caption: !!captions.size };
}

/** Read only boxes for this exact source file and line span. Neither neighbour
 * matching nor basename matching can safely identify artwork in a large paper. */
export async function locateTypesetBox(
  bytes: Uint8Array<ArrayBuffer>, gzip: boolean, node: PaperNode, root: string, signal: AbortSignal,
): Promise<TypesetBox | undefined> {
  signal.throwIfAborted();
  const stream = new Blob([bytes]).stream();
  const reader = (gzip ? stream.pipeThrough(new DecompressionStream('gzip')) : stream).getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  const source = inputPath(node.filePath, root);
  const tags = new Set<string>();
  const inputs = new Set<string>();
  const boxes: Box[] = [];
  let page = 0, valid = false, ambiguous = false, postamble = false, inflated = 0, unit = 0, dx = NaN, dy = NaN;
  let remainder = new Uint8Array(0), lastYield = performance.now();
  const decoder = new TextDecoder();
  // Windows XeTeX can emit CP936 input paths in an otherwise ASCII SyncTeX
  // stream. Try that encoding only for an invalid UTF-8 Input record; never
  // compare a path containing a decoder replacement character.
  function decodeLines(chunk: Uint8Array) {
    const text = decoder.decode(chunk);
    if (!text.includes('\ufffd') || root.startsWith('/')) return text;
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    let out = '', start = 0;
    for (let at = chunk.indexOf(73); at !== -1; at = chunk.indexOf(73, at + 1)) {
      if (at && chunk[at - 1] !== 10 || chunk[at + 1] !== 110 || chunk[at + 2] !== 112) continue;
      const end = chunk.indexOf(10, at);
      if (end < 0 || end - at > 8192) { ambiguous = true; return ''; }
      const row = chunk.subarray(at, end);
      try { utf8.decode(row); }
      catch {
        try {
          const alt = new TextDecoder('gb18030', { fatal: true }).decode(row);
          out += decoder.decode(chunk.subarray(start, at)) + alt;
          start = end;
        } catch { /* Skip undecodable inputs. */ }
      }
      at = end;
    }
    return start ? out + decoder.decode(chunk.subarray(start)) : text;
  }
  function record(row: string) {
    if (row.startsWith('Input:')) {
      const end = row.indexOf(':', 6);
      const tag = row.slice(6, end);
      if (end < 7 || inputs.size >= 8192 || inputs.has(tag)) { ambiguous = true; return; }
      inputs.add(tag);
      if (!row.includes('\ufffd') && inputPath(row.slice(end + 1), root) === source) tags.add(tag);
    } else if (row.startsWith('Magnification:')) valid = +row.slice(14) === 1000;
    else if (row.startsWith('Unit:')) unit = +row.slice(5);
    else if (row.startsWith('X Offset:')) dx = +row.slice(9);
    else if (row.startsWith('Y Offset:')) dy = +row.slice(9);
    else if (row.startsWith('Postamble:')) postamble = true;
    else if (row[0] === '{') page = +row.slice(1);
    else if (row[0] === '}') page = 0;
    else if (page > 0 && (row[0] === '(' || row[0] === '[')) {
      const comma = row.indexOf(',');
      if (!tags.has(row.slice(1, comma))) return;
      const line = parseInt(row.slice(comma + 1), 10);
      if (!(line >= node.startLine && line <= node.endLine)) return;
      const hit = /^[([]\d+,\d+(?:,\d+)?:(-?\d+),(-?\d+):(\d+),(\d+),(-?\d+)$/.exec(row);
      if (!hit) return;
      const width = +hit[3] * sp, height = (+hit[4] + +hit[5]) * sp;
      if (width < 12 || height < 10) return;
      boxes.push({ page, line, x: +hit[1] * sp, y: (+hit[2] - +hit[4]) * sp, width, height, vertical: row[0] === '[' });
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if ((inflated += value.length) > 12 * 1024 * 1024) return;
      const data = remainder.length ? new Uint8Array(remainder.length + value.length) : value;
      if (remainder.length) {
        data.set(remainder);
        data.set(value, remainder.length);
      }
      const complete = data.lastIndexOf(10) + 1;
      if (data.length - complete > 8192) return;
      remainder = data.slice(complete);
      const chunk = decodeLines(data.subarray(0, complete));
      let i = 0;
      for (let end; (end = chunk.indexOf('\n', i)) !== -1; i = end + 1) {
        if (end - i > 8192 || boxes.length >= 2048 || ambiguous) return;
        record(chunk.slice(i, chunk[end - 1] === '\r' ? end - 1 : end));
      }
      if (performance.now() - lastYield > 5) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        lastYield = performance.now();
      }
    }
    if (!postamble || !valid || ambiguous || unit !== 1 || dx !== 0 || dy !== 0 || tags.size !== 1 || page !== 0) return;
    boxes.sort((a, b) => b.height * b.width - a.height * a.width);
    return choose(node, boxes);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
