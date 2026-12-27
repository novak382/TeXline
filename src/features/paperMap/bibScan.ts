import type { PaperGraph, PaperInput, PaperNode } from './types';
import { detached, lineReader, plain, recordIssue, spaces } from './texScan';

type File = PaperInput['files'][number];
interface Entry {
  file: File; type: string; start: number; end: number; fieldsAt: number;
  startLine: number; startColumn: number; endLine: number; endColumn: number;
}

// BibTeX values may be quoted or braced with nested fields such as {DNA}.
// A quote in a braced value and } in a quoted value are both ordinary text.
function closing(s: string, start: number, close: string, stop: number): number {
  let depth = 0, quoted = close === '"';
  for (let i = start; i < stop; i++) {
    const char = s[i];
    if (char === '\\') { i++; continue; }
    if (char === '{') depth++;
    else if (depth) { if (char === '}') depth--; }
    else if (char === '"' && close !== '"') quoted = !quoted;
    else if (char === close && (!quoted || close === '"')) return i;
  }
  return stop;
}

// Index spans, not abstracts or full parsed bibliographies. A duplicate stays
// ambiguous even when two entries happen to have the same title.
export function indexBib(files: File[], graph: PaperGraph): Map<string, Entry | null> {
  const entries = new Map<string, Entry | null>();
  let budget = 12_000_000;
  for (const file of files) {
    const s = file.text.slice(0, budget);
    if (s.length !== file.text.length) graph.truncated = true;
    budget -= s.length;
    const lineAt = lineReader(s);
    let previousLine = 1, lineBreak = -1;
    function position(at: number) {
      const line = lineAt(at);
      if (line !== previousLine) {
        lineBreak = s.lastIndexOf('\n', at - 1);
        previousLine = line;
      }
      return { line, column: at - lineBreak };
    }
    const head = /%[^\n]*|@([a-zA-Z]+)\s*([({])/g;
    let m;
    while ((m = head.exec(s))) {
      if (!m[1]) continue;
      const type = m[1].toLowerCase();
      const end = closing(s, head.lastIndex, m[2] === '(' ? ')' : '}', s.length);
      if (end === s.length) { graph.truncated = true; break; }
      const keyAt = head.lastIndex;
      head.lastIndex = end + 1;
      if (/^(?:preamble|comment|string)$/.test(type)) continue;
      let comma = keyAt;
      while (comma < end && s[comma] !== ',') comma++;
      if (comma >= end || comma - keyAt > 512) continue;
      const key = s.slice(keyAt, comma).trim();
      if (!key) continue;
      if (entries.size >= 60_000) { graph.truncated = true; return entries; }
      const from = position(m.index), to = position(end + 1);
      entries.set(key, entries.has(key) ? null : {
        file, type, start: m.index, end: end + 1, fieldsAt: comma + 1,
        startLine: from.line, startColumn: from.column, endLine: to.line, endColumn: to.column,
      });
    }
  }
  return entries;
}

interface BibLink { command: string; key: string; line: number; column: number }
export function readBib(entry: Entry, key: string, graph: PaperGraph): { node: Omit<PaperNode, 'id'>; links: BibLink[] } {
  const { file, start, end, fieldsAt, type, startLine, startColumn, endLine, endColumn } = entry;
  const s = file.text, stop = end - 1;
  const lineAt = lineReader(s.slice(start, end));
  let lastLine = startLine, lineBreak = start - startColumn;
  const links: BibLink[] = [], fields = new Map<string, string>();
  const field = /([a-zA-Z][a-zA-Z0-9_-]*)\s*=\s*/y;
  for (let at = fieldsAt; at < stop;) {
    at = spaces(s, at);
    if (s[at] === ',') { at++; continue; }
    if (s[at] === '%') {
      const nl = s.indexOf('\n', at);
      at = nl === -1 ? stop : nl + 1;
      continue;
    }
    field.lastIndex = at;
    const m = field.exec(s);
    if (!m) break;
    const name = m[1].toLowerCase();
    at = field.lastIndex;
    let value = '', literal = true, clipped = false;
    do {
      if (s[at] === '#') at = spaces(s, at + 1);
      const delim = s[at], grouped = delim === '{' || delim === '"';
      if (grouped) at++;
      const begin = at;
      if (grouped) at = closing(s, at, delim === '{' ? '}' : '"', stop);
      else while (at < stop && !/[\s,#]/.test(s[at])) at++;
      if (!grouped && !/^\d+$/.test(s.slice(begin, at))) literal = false;
      if (at - begin > 2048 - value.length) clipped = true;
      if (value.length < 2048) value += s.slice(begin, Math.min(at, begin + 2048 - value.length));
      at = spaces(s, at + Number(grouped));
    } while (at < stop && s[at] === '#');
    if (/^(?:crossref|xref|related|xdata|entryset)$/.test(name)) {
      // A bare value can be a string macro. Never project its spelling or a
      // clipped prefix of a long value as an explicit dependency.
      const line = startLine + lineAt(m.index - start) - 1;
      if (!literal || clipped || /[\\{}#]/.test(value)) {
        if (graph.coverage) recordIssue(graph.coverage, { filePath: file.filePath, line, command: m[1],
          reason: clipped ? 'budget' : 'dynamic' });
        graph.truncated = true;
        continue;
      }
      if (line !== lastLine) {
        lineBreak = s.lastIndexOf('\n', m.index - 1);
        lastLine = line;
      }
      for (const ref of value.split(',')) {
        if (links.length === 1024) { graph.truncated = true; break; }
        if (ref.trim()) links.push({ command: m[1], key: ref.trim(), line, column: m.index - lineBreak });
      }
    } else if (/^(?:title|author|editor|year|date|journal|journaltitle|booktitle|publisher|doi)$/.test(name)) {
      fields.set(name, plain(value, name === 'title' ? 512 : 180));
    }
  }
  const author = fields.get('author') || fields.get('editor');
  const year = fields.get('year') || fields.get('date')?.match(/^\d{4}/)?.[0];
  const venue = fields.get('journal') || fields.get('journaltitle') || fields.get('booktitle') || fields.get('publisher');
  return {
    node: {
      kind: 'reference', env: detached(type), title: fields.get('title') || key, key,
      filePath: file.filePath, startLine, startColumn, endLine, endColumn, bib: { author, year, venue, doi: fields.get('doi') },
      summary: [author, year].filter(Boolean).join(' · ') || undefined,
    },
    links,
  };
}
