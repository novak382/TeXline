import { indexBib, readBib } from './bibScan';
import { projectChild, projectCoverage, projectSource, recordIssue, SourceOccurrences } from './texScan';
import { nodeLabel } from './nodeLabel';
import {
  algorithmBody, bibliographyNames, citeCommand, codeBody, detached, environments, figureBody, group, lineReader,
  literalPath, options, plain, refCommand, skipOptions, spaces, tableBody,
} from './texScan';
import type { PaperEdge, PaperGraph, PaperInput, PaperKind, PaperNode } from './types';

type File = PaperInput['files'][number];
type Evidence = Omit<PaperEdge, 'to' | 'origin'> & { command: string; key: string };
interface Scope {
  node: PaperNode; start: number; body: number; until?: number;
  wrapper?: { env: string; line: number; column: number; evidenceAt: number; nodesAt: number };
  rowAt?: (pos: number) => PaperNode | undefined;
  proofRef?: number;
}
const sectionRanks = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const maxNodes = 8192, maxLinks = 24_576, maxFiles = 160;
const unstar = (s: string) => s.replace(/\*$/, '');
const envKind = (base: string) => environments.find(([re]) => re.test(base))?.[1];
const isBody = (base: string) => tableBody.test(base) || figureBody.test(base) || codeBody.test(base) || algorithmBody.test(base);
const floatKind = (base: string): PaperKind => {
  const kind = envKind(base);
  return kind === 'figure' || kind === 'table' || kind === 'algorithm' || kind === 'code' ? kind : 'object';
};
// Keep distinct paths distinct on a case-sensitive volume, just as the
// workspace loader does. In a POSIX absolute path a backslash is literal.
const pathKey = (p: string) => (p.startsWith('/') ? p : p.replace(/\\/g, '/'))
  .replace(/(?:^|\/)\.\//g, m => m === './' ? '' : '/');
const directory = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
const cleanKey = (s: string) => !!s && s.length <= 512 && !/[\\{}\x00-\x1f#]/.test(s);

function* keyList(keys: string) {
  let start = 0;
  // Never turn an inner comma in \pick{a,b,c} into a reference to b.
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === '\\') { i++; continue; }
    if (keys[i] === '{' || keys[i] === '[') {
      const arg = group(keys, i, keys[i]);
      if (!arg) break;
      i = arg.end - 1;
    } else if (keys[i] === ',') {
      yield keys.slice(start, i);
      start = i + 1;
    }
  }
  yield keys.slice(start);
}

// AMS alignments number their top-level rows. Nested split, aligned, matrices
// and braced text may contain identical delimiters but have no separate counter.
// Read the masked display once, retaining only addressable rows until its end.
const rowDisplays = /^(?:align|flalign|x?x?alignat|eqnarray|gather)$/;
function displayRows(text: string, raw: string, at: number, env: string, budget: number) {
  const result: { start: number; end: number; row: number }[] = [];
  const nested: string[] = [];
  const tokens = /\\([a-zA-Z@]+)\*?|\\([^\n])|[{}]/g;
  // AMS uses a non-space-skipping lookahead for both * and [. A percent
  // immediately after the token removes its newline and following indentation.
  // The offset-preserving mask alone cannot distinguish that from a real space.
  function adjacent(index: number) {
    while (raw[index] === '%') {
      const end = raw.indexOf('\n', index + 1);
      if (end < 0) return raw.length;
      index = end + 1;
      while (raw[index] === ' ' || raw[index] === '\t') index++;
    }
    return index;
  }
  let start = at, row = 0, braces = 0, addressed = false;
  if (env.includes('alignat')) {
    const pairs = group(text, at);
    if (pairs) start = pairs.end;
    else {
      const token = spaces(text, at);
      if (!/\d/.test(text[token] ?? '')) return;
      start = token + 1;
    }
  }
  function finishRow(end: number) {
    const first = spaces(text, start);
    if (first >= end) return true;
    row++;
    if (!addressed) return true;
    while (end > first && /\s/.test(text[end - 1])) end--;
    result.push({ start: first, end, row });
    addressed = false;
    return result.length < budget;
  }
  tokens.lastIndex = start;
  let match;
  while ((match = tokens.exec(text))) {
    const cmd = match[1], after = tokens.lastIndex;
    if (cmd === 'endinput') return;
    if (cmd === 'label' || cmd === 'tag') addressed = true;
    if (match[0] === '{') { braces++; continue; }
    if (match[0] === '}') { if (--braces < 0) return; continue; }
    if (braces) continue;
    if (cmd === 'begin' || cmd === 'end') {
      const name = group(text, after, '{', 256);
      if (!name || nested.length >= 64) return;
      tokens.lastIndex = name.end;
      if (cmd === 'begin') nested.push(name.text.trim());
      else if (!nested.length) {
        if (name.text.trim() !== env) return;
        finishRow(match.index);
        return result;
      } else if (nested.pop() !== name.text.trim()) return;
    } else if (!nested.length && (match[2] === '\\' || cmd === 'cr' || cmd === 'tabularnewline')) {
      if (!finishRow(match.index)) return result;
      const token = adjacent(after);
      const nextToken = text[token] === '*' ? adjacent(token + 1) : token;
      const next = env.startsWith('eqnarray') ? spaces(text, nextToken) : nextToken;
      const gap = text[next] === '[' ? group(text, next, '[') : undefined;
      if (!gap && text[next] === '[') return;
      start = tokens.lastIndex = gap?.end ?? next;
    } else if (!nested.length && (cmd === 'intertext' || cmd === 'shortintertext')) {
      const prose = group(text, after);
      if (!prose || spaces(text, start) !== match.index) return;
      start = tokens.lastIndex = prose.end;
    }
  }
}

// A reference in the proof body, or a source credited in its title, is not
// a proof-of relation. Keep unrecognised headings as ordinary references.
function proofReference(title: string) {
  const ref = /\\(?:ref|[cC]ref|[aA]utoref)\*?\s*\{[^,{}]+\}/.exec(title);
  if (!ref) return;
  const heading = (title.slice(0, ref.index) + '#' + title.slice(ref.index + ref[0].length))
    .replace(/[~\s]+/g, ' ').trim();
  if (/^(?:proof of (?:the )?(?:(?:theorem|lemma|claim|proposition|corollary|conjecture|result) )?#|(?:引理|定理|命题|推论|猜想|结论)?\s*#\s*的?证明)[.。]?$/i.test(heading)) return ref.index;
}

function displayMath(body: string, env: string, row = false): string | undefined {
  if (env === 'subequations' || /\\(?:short)?intertext\b/.test(body)) return;
  const commands = /\\\\|\\(label|tag|notag|nonumber|displaybreak)(?![a-zA-Z@])\*?/g;
  let tex = '', prev = 0, match;
  while ((match = commands.exec(body))) {
    if (!match[1]) continue;
    tex += body.slice(prev, match.index);
    if (match[1] === 'label' || match[1] === 'tag') {
      const arg = group(body, skipOptions(body, commands.lastIndex));
      if (!arg) return;
      commands.lastIndex = arg.end;
    } else if (match[1] === 'displaybreak') commands.lastIndex = skipOptions(body, commands.lastIndex);
    prev = commands.lastIndex;
  }
  tex = (tex + body.slice(prev)).trim();
  if (!tex || tex.length > 1400) return;
  if (/^(?:align|flalign|x?x?alignat|eqnarray)/.test(env)) {
    if (!row && env.includes('alignat')) tex = tex.replace(/^(?:\{\s*\d+\s*\}|\d)/, '');
    return '\\begin{aligned}' + detached(tex) + '\\end{aligned}';
  }
  if (/^(?:gather|multline)/.test(env)) return '\\begin{gathered}' + detached(tex) + '\\end{gathered}';
  return detached(tex);
}

function register(index: Map<string, string | null>, key: string, node: PaperNode) {
  index.set(key, index.has(key) ? null : node.id);
}

// Only on host-provided snapshots. Resolve forward references and duplicates
// after the scan. Never infer a dependency from proximity or shared citations.
export function buildPaperGraph(input: PaperInput): PaperGraph {
  const { rootPath, lang } = input;
  const root: PaperNode = {
    id: 'n0', kind: 'document', title: rootPath.split(/[\\/]/).pop()?.replace(/\.tex$/i, '') || '',
    filePath: rootPath, startLine: 1, endLine: 1,
  };
  root.title ||= nodeLabel(root, lang);
  const graph: PaperGraph = { rootPath, title: root.title, nodes: [root], edges: [], unresolved: [], truncated: false };
  const coverage = graph.coverage = projectCoverage(input.scope);
  const occurrences = new SourceOccurrences();
  let filter: Set<string> | undefined;
  const labels = new Map<string, string | null>(), references = new Map<string, string | null>();
  const captionRefs = new Map<string, string>();
  let unknownLibrary = false;
  let mergedKeys: 'natbib' | 'mcite' | undefined;
  const unnumbered = new Set<string>();
  const propositions = new Set<string>();
  const custom = new Map<string, { kind: PaperKind; name: string }>();
  const sections: { rank: number; node: PaperNode }[] = [];
  const evidence: Evidence[] = [];
  const files = new Map<string, File>(), visited = new Set<File>(), bibPaths = new Set<string>();
  const rootDir = directory(pathKey(rootPath));
  for (const file of input.files.slice(0, maxFiles)) files.set(pathKey(file.filePath), file);
  if (input.files.length > maxFiles) graph.truncated = true;
  let sourceBudget = 16_000_000, snippetBudget = 2_000_000, labelBudget = maxLinks;
  const section = () => sections.at(-1)?.node || root;

  function add(data: Omit<PaperNode, 'id'>, parent: PaperNode): PaperNode {
    const node = { ...data, id: 'n' + graph.nodes.length.toString(36), parentId: parent.id };
    graph.nodes.push(node);
    if (node.kind === 'theorem') propositions.add(node.id);
    graph.edges.push({ kind: 'contains', from: parent.id, to: node.id, origin: 'structural',
      filePath: node.filePath, line: node.startLine, column: node.startColumn });
    return node;
  }

  function literal(key: string, filePath: string, line: number, command: string) {
    if (cleanKey(key)) return true;
    recordIssue(coverage, { reason: key.length > 512 ? 'budget' : 'dynamic', filePath, line, command });
    graph.truncated = true;
    return false;
  }
  function define(node: PaperNode, key: string, filePath: string, line: number, column: number) {
    if (!literal(key, filePath, line, 'label')) return;
    if (--labelBudget < 0) { graph.truncated = true; return; }
    key = detached(key);
    register(labels, key, node);
    const site: NonNullable<PaperNode['labelSites']>[number] = { key, line, column };
    if (node.filePath !== filePath) site.filePath = filePath;
    // Most objects have exactly one label. Use compact arrays for this
    // common case instead of two growable backing stores per equation.
    if (node.labels) {
      node.labels.push(key);
      node.labelSites!.push(site);
    } else {
      node.label = key;
      node.labels = [key];
      node.labelSites = [site];
    }
    return site;
  }

  // Resolve caption references only once all labels (including forward and
  // duplicate definitions) are known. Never rewrite the source or its keys.
  function captionText(node: PaperNode, source: string) {
    node.title = plain(source);
    if (input.aux?.size && source.length <= 2048 && /\\(?:eq|page)?ref\b/.test(source)) {
      captionRefs.set(node.id, source);
    } else if (captionRefs.size) captionRefs.delete(node.id);
  }

  function cite(from: PaperNode, kind: Evidence['kind'], filePath: string, line: number, column: number,
                command: string, keys: string, excerpt?: string) {
    const multi = kind === 'cite' || /^(?:[cC](?:page)?ref|labelc(?:page)?ref)\*?$/.test(command);
    for (const value of multi && keys.includes(',') ? keyList(keys) : [keys]) {
      let key = value.trim();
      if (key === '*' && /^nocite\*?$/i.test(command)) continue;
      if (mergedKeys && kind === 'cite' && !/^nocite\*?$/i.test(command)) {
        // Merge markers and per-key notes are syntax only in these dialects.
        // In ordinary BibTeX a leading asterisk can be part of the key.
        let at = Number(key.startsWith('*'));
        if (mergedKeys === 'natbib') {
          for (let n = 0; n < 2; ++n) {
            const note = group(key, at, '[');
            if (!note) break;
            at = note.end;
          }
        }
        key = key.slice(at).trim();
      }
      if (!literal(key, filePath, line, command)) continue;
      if (evidence.length >= maxLinks) { graph.truncated = true; return; }
      evidence.push({ from: from.id, kind, ...(excerpt ? { excerpt } : {}), filePath, line, column, command: detached(command), key: detached(key) });
    }
  }

  function visit(file: File, depth: number, inherited?: PaperNode, inPreamble = false, prefix = '', compiled = true, conditional = false) {
    if (visited.has(file)) return;
    if (depth > 16 || !sourceBudget) { graph.truncated = true; return; }
    visited.add(file);
    occurrences.enter(file.filePath);
    const { filePath } = file;
    coverage.files.push(filePath);
    (!compiled ? coverage.excludedFiles : conditional ? coverage.conditionalFiles : coverage.activeFiles).push(filePath);
    const raw = file.text.slice(0, sourceBudget);
    if (raw.length !== file.text.length) graph.truncated = true;
    sourceBudget -= raw.length;
    const { masked: text, requests } = projectSource(raw);
    const pending = new Map<number, typeof requests[number]>();
    for (const request of requests) {
      if (request.problem || request.conditional) {
        recordIssue(coverage, { reason: request.problem ?? 'conditional', filePath, line: request.line, command: request.command });
        if (/^(?:bibliography|add(?:global|section)?bibresource|(?:new)?refsection)$/.test(request.command)) unknownLibrary = true;
        if (request.problem) { graph.truncated = true; continue; }
      }
      pending.set(request.start, request);
    }
    for (const resource of bibliographyNames(text)) {
      if (bibPaths.size >= maxFiles) { graph.truncated = true; break; }
      bibPaths.add(rootDir + pathKey(resource));
    }
    const lineAt = lineReader(text);
    const open: Scope[] = [];
    const minipages: PaperNode[] = [];
    function active() {
      const scope = open.at(-1);
      return scope?.rowAt?.(pos) ?? scope?.node;
    }
    const current = () => active() ?? inherited ?? section();
    const isRoot = pathKey(filePath) === pathKey(rootPath);
    let preamble = inPreamble || (text.includes('document') && /(?:^|[^\\])(?:\\\\)*\\begin\s*\{document\}/.test(text));
    let attached: { node: PaperNode; start?: number; end: number } | undefined;
    let fragment: { node: PaperNode; start: number; end: number; caption: boolean } | undefined;
    let panel: { parent: PaperNode; start: number; end: number; line: number; column: number;
      image?: string; evidenceAt?: number; nodesAt?: number } | undefined;
    let line = 1, pos = 0, last = text.length;
    let previousLine = 1, lastBreak = -1;
    function column() {
      if (previousLine !== line) {
        lastBreak = text.lastIndexOf('\n', pos - 1);
        previousLine = line;
      }
      return pos - lastBreak;
    }
    function create(kind: PaperKind, env: string, title = '', parent = current()) {
      return add({ kind, env: detached(env), title: detached(title), filePath, startLine: line, endLine: line,
        startColumn: column() }, parent);
    }
    function excerpt(node: PaperNode, start: number, end: number) {
      if (node.startColumn && end > start && text[end - 1] !== '\n') {
        node.endColumn = node.startLine === node.endLine
          ? node.startColumn + end - start : end - text.lastIndexOf('\n', end - 1);
      }
      const size = Math.min(8192, end - start);
      if (size <= 0 || size > snippetBudget + (node.snippet?.length ?? 0)) return;
      snippetBudget += node.snippet?.length ?? 0;
      node.snippet = detached(raw.slice(start, start + size));
      snippetBudget -= size;
    }
    function indexRows(scope: Scope) {
      const { node, body, start } = scope;
      const rows = displayRows(text, raw, body, node.env!, maxNodes - graph.nodes.length);
      if (!rows) {
        recordIssue(coverage, { reason: 'dynamic', filePath, line, command: node.env });
        graph.truncated = true;
        return;
      }
      if (!rows.length) return;
      let cursor = start, rowLine = node.startLine, lineBreak = start - node.startColumn!;
      function advance(to: number) {
        for (; cursor < to; cursor++) {
          if (text.charCodeAt(cursor) === 10) { rowLine++; lineBreak = cursor; }
        }
      }
      // Materialise a row only when its live source is visited. A partial
      // snapshot can then preserve its addressable prefix under the node cap.
      let i = 0, child: PaperNode | undefined;
      scope.rowAt = position => {
        while (i < rows.length && rows[i].end <= position) { i++; child = undefined; }
        if (i >= rows.length || position < rows[i].start) return;
        if (child) return child;
        if (graph.nodes.length >= maxNodes) { graph.truncated = true; return; }
        const { start, end, row } = rows[i];
        advance(start);
        const startLine = rowLine, startColumn = start - lineBreak;
        advance(end);
        child = add({ kind: 'equation', env: node.env, filePath, title: '', row,
          startLine, startColumn, endLine: rowLine, endColumn: end - lineBreak }, node);
        excerpt(child, start, end);
        if (end - start <= 2048) child.mathTex = displayMath(text.slice(start, end), node.env!, true);
        return child;
      };
    }
    // A captionof and a free-standing object may appear in either order.
    // Only pair siblings with the same explicit type and no intervening text.
    function pair(kind: PaperKind, caption: boolean) {
      if (!fragment || fragment.caption !== caption || fragment.node.kind !== kind ||
          fragment.node.parentId !== current().id) return;
      const after = attached?.node === fragment.node ? Math.max(fragment.end, attached.end) : fragment.end;
      if (pos < after) return;
      const matched = fragment;
      fragment = undefined;
      if (!/^(?:\s|\\(?:par|centering|noindent)\b)*$/.test(text.slice(after, pos))) return;
      return matched;
    }
    function finish(end: number, bodyEnd = end) {
      const { node, start, body, wrapper } = open.pop()!;
      if (wrapper) {
        if (node.kind === 'table' || node.kind === 'figure') {
          panel = { parent: node, start, end, line: wrapper.line, column: wrapper.column,
            evidenceAt: wrapper.evidenceAt, nodesAt: wrapper.nodesAt };
        }
        return;
      }
      node.endLine = lineAt(Math.max(start, end - 1));
      excerpt(node, start, end);
      if (!node.title && isBody(unstar(node.env!))) fragment = { node, start, end, caption: false };
      const content = text.slice(body, Math.min(bodyEnd, body + 2048));
      if (node.kind === 'equation') {
        if (bodyEnd - body <= 2048) node.mathTex = displayMath(content, node.env!);
        const parent = current();
        if (parent.kind === 'theorem') parent.mathTex ??= node.mathTex;
      } else if (/^(?:proof|theorem|quote|reference|footnote|object|section)$/.test(node.kind)) {
        node.summary = plain(content, 320) || undefined;
        if (!node.title && /^(?:quote|reference|footnote)$/.test(node.kind)) {
          node.title = plain(content, node.kind === 'reference' ? 512 : 72);
        }
      }
    }

    function objectOptions(node: PaperNode, fields: string) {
      for (const [name, value] of options(fields)) {
        if (name === 'label' && !(node.kind === 'table' && value.trim() === 'none')) define(node, value.trim(), filePath, line, column());
        else if ((name === 'caption' || name === 'title') && !node.title) captionText(node, value);
      }
    }
    function quoteArgs(name: string, at: number) {
      if (/^(?:foreign|hyphen)/.test(name)) {
        const language = group(text, at);
        if (!language) return;
        at = language.end;
      }
      at = skipOptions(text, at);
      const key = /cquote$/.test(name) ? group(text, at) : undefined;
      if (/cquote$/.test(name) && !key) return;
      return { at: key ? skipOptions(text, key.end) : at, key: key?.text };
    }
    function begin(env: string, at: number) {
      const base = unstar(env);
      const declared = custom.get(base);
      const kind = declared?.kind ?? envKind(base);
      if (!kind) return;
      if (base === 'frame') {
        at = group(text, at, '<')?.end ?? at;
        const defaults = group(text, at, '[');
        if (defaults?.text.trimStart().startsWith('<')) at = defaults.end;
      }
      const option = kind === 'equation' ? undefined : group(text, at, '[');
      const inner = isBody(base);
      const hasKeys = kind === 'code' || kind === 'algorithm' || base.endsWith('tblr') || base === 'frame';
      const paired = inner && pair(kind, true);
      if (!paired && inner && kind === current().kind) {
        const node = current();
        if (hasKeys && option) objectOptions(node, option.text);
        // Remember even same-name nested grids so the inner \end{tabular}
        // cannot end its parent and send its caption to a different object.
        open.push({ node, start: pos, body: at,
          wrapper: { env, line, column: column(), evidenceAt: evidence.length, nodesAt: graph.nodes.length } });
        return;
      }
      const node = paired ? paired.node : create(kind, env);
      if (paired) node.env = detached(env);
      if (declared) node.displayKind = declared.name;
      if (kind === 'theorem' || kind === 'proof') node.title = plain(option?.text || '');
      if (kind === 'section') {
        node.level = (section().level || 0) + 1;
        if (base === 'frame') node.title = plain(group(text, option?.end ?? at)?.text ?? '');
      }
      if (hasKeys && option) objectOptions(node, option.text);
      const quote = kind === 'quote' && base.includes('display') ? quoteArgs(base, at) : undefined;
      if (quote?.key) cite(node, 'cite', filePath, line, column(), base, quote.key);
      const scope: Scope = { node, start: paired ? paired.start : pos, body: quote?.at ?? option?.end ?? at };
      if (kind === 'proof' && option) {
        const ref = proofReference(option.text);
        if (ref !== undefined) scope.proofRef = option.start + 1 + ref;
      }
      if (kind === 'equation' && rowDisplays.test(base)) indexRows(scope);
      open.push(scope);
    }
    function close(env: string, end: number) {
      let index = open.length - 1;
      while (index >= 0 && (open[index].wrapper?.env || open[index].node.env) !== env) index--;
      if (index < 0) return;
      while (open.length - 1 > index) finish(pos);
      finish(end, pos);
    }
    function closeInline(end: number) {
      while (open.length && (open.at(-1)?.until ?? Infinity) <= end) {
        const stop = open.at(-1)!.until!;
        finish(stop, stop - 1);
      }
    }

    const commands = /\\([a-zA-Z@]+)(\*)?|\\([^\n])|\$\$/g;
    let match;
    while ((match = commands.exec(text))) {
      pos = match.index;
      closeInline(pos);
      // The first command within a row can materialise both the row itself
      // and a nested object. Reserve enough capacity before consuming it.
      const needed = open.at(-1)?.rowAt ? 2 : 1;
      if (graph.nodes.length + needed > maxNodes || open.length >= 64 || minipages.length >= 64 || evidence.length >= maxLinks) {
        last = pos;
        graph.truncated = true;
        break;
      }
      line = lineAt(pos);
      const cmd = match[1], at = commands.lastIndex;
      if (!cmd) {
        if (!preamble) {
          const dollars = match[0] === '$$';
          if (match[3] === ']' || dollars && current().env === '$$') close(dollars ? '$$' : '\\[', at);
          else if (match[3] === '[' || dollars) {
            open.push({ node: create('equation', match[0]), start: pos, body: at });
          }
        }
        continue;
      }
      if (cmd === 'endinput') { last = pos; break; }
      if (cmd === 'begin' || cmd === 'end') {
        const env = group(text, at, '{', 256);
        if (!env) continue;
        commands.lastIndex = env.end;
        const name = env.text.trim();
        if (name === 'document') {
          if (cmd === 'end') { last = pos; break; }
          preamble = false;
        } else if (!preamble) {
          if (name === 'minipage') {
            if (cmd === 'begin') minipages.push(current());
            else minipages.pop();
          } else if (cmd === 'begin') begin(name, env.end);
          else if (name === 'thebibliography' && open.at(-1)?.node.env === 'bibitem') finish(pos);
          else close(name, env.end);
        }
        continue;
      }
      const request = pending.get(pos);
      if (request) {
        pending.delete(pos);
        commands.lastIndex = request.end;
        if (request.filter) { if (compiled && !conditional) filter = new Set(request.filter); continue; }
        const context = { filePath, line, command: cmd, target: request.target };
        const target = projectChild(request, prefix, filter);
        if (!target) {
          recordIssue(coverage, { ...context, reason: 'dynamic' });
          graph.truncated = true;
          continue;
        }
        const key = rootDir + target.suffix;
        const child = files.get(key) ?? files.get(target.suffix);
        if (target.excluded && input.scope === 'compile') {
          const excluded = child?.filePath ?? (rootPath.includes('\\') ? key.replace(/\//g, '\\') : key);
          if (coverage.excludedFiles.length < maxFiles && !coverage.excludedFiles.includes(excluded)) coverage.excludedFiles.push(excluded);
          continue;
        }
        if (!child || depth >= 16 || !sourceBudget) {
          recordIssue(coverage, { ...context, reason: depth >= 16 || !sourceBudget ? 'budget' : 'unread' });
          graph.truncated = true;
        } else if (visited.has(child)) {
          recordIssue(coverage, { ...context, reason: occurrences.revisit(child.filePath)! });
        } else {
          visit(child, depth + 1, active() ?? inherited, preamble, target.prefix,
            compiled && !target.excluded, conditional || !!request.conditional);
        }
        continue;
      }
      if (/^(?:usepackage|RequirePackage|documentclass|PassOptionsToPackage)$/.test(cmd)) {
        const opt = group(text, at, cmd === 'PassOptionsToPackage' ? '{' : '[');
        const names = group(text, opt?.end ?? at)?.text.split(',').map(s => s.trim());
        if (cmd === 'documentclass') {
          if (names?.some(n => /^revtex(?:4(?:-\d+)?)?$/.test(n))) mergedKeys = 'natbib';
          if (names?.includes('achemso')) mergedKeys = 'mcite';
        } else if (names?.includes('natbib') && opt &&
            Array.from(keyList(opt.text)).some(v => /^(?:merge|mcite|elide)$/.test(v.trim()))) {
          mergedKeys = 'natbib';
        } else if (names?.includes('mciteplus') || names?.includes('mcite')) mergedKeys ??= 'mcite';
        continue;
      }
      if (cmd === 'title') {
        const title = group(text, skipOptions(text, at));
        if (title && (isRoot || preamble)) graph.title = root.title = plain(title.text) || root.title;
        continue;
      }
      if (cmd === 'newtheorem' || cmd === 'newfloat' || cmd === 'floatname') {
        const name = group(text, at);
        const body = name && group(text, skipOptions(text, name.end));
        if (name && body && custom.size < 512) custom.set(name.text, {
          kind: cmd === 'newtheorem' ? 'theorem' : floatKind(name.text),
          name: cmd === 'newfloat' ? detached(name.text) : plain(body.text, 60),
        });
        continue;
      }
      if (cmd === 'DeclareFloatingEnvironment') {
        const opt = group(text, at, '[');
        const env = group(text, opt?.end ?? at);
        const name = opt && new Map(options(opt.text)).get('name');
        if (env && custom.size < 512) custom.set(env.text, { kind: floatKind(env.text), name: plain(name || env.text, 60) });
        continue;
      }
      if (cmd === 'graphicspath') {
        const paths = group(text, at);
        if (paths) {
          let part, i = 0;
          const out: string[] = graph.graphicsPaths ??= [];
          while (out.length < 24 && (part = group(paths.text, i))) {
            const safe = literalPath(part.text);
            if (safe && !out.includes(safe)) out.push(safe);
            i = part.end;
          }
        }
        continue;
      }
      if (preamble) continue;
      const rank = sectionRanks.indexOf(cmd);
      if (rank >= 0) {
        const title = group(text, skipOptions(text, at));
        if (!title) continue;
        while (sections.length && sections.at(-1)!.rank >= rank) {
          const previous = sections.pop()!.node;
          if (previous.filePath === filePath) previous.endLine = Math.max(previous.startLine, line - 1);
        }
        const node = create('section', match[0].slice(1), plain(title.text), section());
        node.level = sections.length + 1;
        sections.push({ node, rank });
        attached = { node, end: title.end };
        continue;
      }
      if (cmd === 'bibitem') {
        const arg = group(text, skipOptions(text, at));
        if (!arg) continue;
        const key = detached(arg.text.trim());
        if (!cleanKey(key)) continue;
        if (open.at(-1)?.node.env === 'bibitem') finish(pos);
        const node = create('reference', cmd, '', root);
        node.key = key;
        register(references, key, node);
        open.push({ node, start: pos, body: arg.end });
        continue;
      }
      if (cmd === 'schemestart' || cmd === 'schemestop') {
        if (cmd === 'schemestart') begin('schemestart', at);
        else close('schemestart', at);
        continue;
      }
      if (/^(?:footnote|footnotetext|endnote|thanks|marginpar|sidenote|sidenotetext|enquote|epigraph|(?:foreign|hyphen)?(?:block|text)c?quote|(?:foreign|hyphen)quote)$/.test(cmd)) {
        const quote = cmd.endsWith('quote') || cmd === 'epigraph';
        const args = quote ? quoteArgs(cmd, at) : { at: skipOptions(text, group(text, at, '<')?.end ?? at), key: undefined };
        if (!args) continue;
        const arg = group(text, args.at);
        if (arg) {
          const node = create(quote ? 'quote' : 'footnote', cmd);
          if (args.key) cite(node, 'cite', filePath, line, column(), cmd, args.key);
          const credit = cmd === 'epigraph' ? group(text, arg.end) : undefined;
          open.push({ node, start: pos, body: arg.start + 1, until: credit?.end ?? arg.end });
        }
        continue;
      }
      if (/^(?:subfloat|subfigure|subtable|subcaptionbox|captionbox)$/.test(cmd)) {
        const box = cmd.endsWith('box');
        const first = group(text, at, '['), second = first && !box ? group(text, first.end, '[') : undefined;
        const caption = box ? group(text, first?.end ?? at) : second ?? first;
        const body = group(text, skipOptions(text, caption?.end ?? at));
        if (!body || (box && !caption)) continue;
        const kind = current().kind === 'table' || cmd === 'subtable' ? 'table' : 'figure';
        // Each captionbox advances its own counter. A shared outer float can
        // contain several side-by-side boxes with unrelated labels.
        const node = create(kind, cmd);
        if (caption) captionText(node, caption.text);
        attached = { node, start: pos, end: body.end };
        open.push({ node, start: pos, body: body.start + 1, until: body.end });
        continue;
      }
      if (/^(?:caption|subcaption|frametitle|captionof|tablecaption|figcaption|tblcaption)$/.test(cmd)) {
        const type = cmd === 'captionof' ? group(text, at) : undefined;
        if (cmd === 'captionof' && !type) continue;
        const after = cmd === 'frametitle' ? group(text, at, '<')?.end ?? at : type?.end ?? at;
        const arg = group(text, skipOptions(text, after));
        if (!arg) continue;
        const owner = current();
        const inPanel = cmd === 'caption' && minipages.at(-1) === owner && !open.at(-1)?.wrapper;
        if ((cmd === 'subcaption' || inPanel || type?.text.trim() === owner.kind) &&
            /^(?:figure|table)$/.test(owner.kind) && !/^sub/.test(owner.env ?? '')) {
          const nested = panel && panel.parent === owner && pos >= panel.end &&
            spaces(text, panel.end) === pos ? panel : undefined;
          const node = add({ kind: owner.kind, env: cmd, title: '', filePath, endLine: line,
            startLine: nested?.line ?? line, startColumn: nested?.column ?? column() }, owner);
          captionText(node, arg.text);
          if (nested?.image) node.images = [nested.image];
          // A trailing caption identifies the preceding grid or drawing.
          // Move only evidence and children created inside that exact body.
          if (nested?.evidenceAt !== undefined && nested.nodesAt !== undefined) {
            for (let i = nested.evidenceAt; i < evidence.length; i++) {
              if (evidence[i].from === owner.id) evidence[i].from = node.id;
            }
            for (let i = nested.nodesAt; i < graph.nodes.length - 1; i++) {
              const child = graph.nodes[i];
              if (child.parentId !== owner.id) continue;
              child.parentId = node.id;
              // Only one containment edge per non-root node exists at this
              // stage. Explicit links are resolved after all files are read.
              graph.edges[i - 1].from = node.id;
            }
          }
          if (!nested) fragment = { node, start: pos, end: arg.end, caption: true };
          panel = undefined;
          attached = { node, start: nested?.start ?? pos, end: arg.end };
          open.push({ node, start: nested?.start ?? pos, body: arg.start + 1, until: arg.end });
          continue;
        }
        const name = type?.text.trim() ?? (cmd === 'tablecaption' || cmd === 'tblcaption' ? 'table' :
          cmd === 'figcaption' ? 'figure' : '');
        if (name) {
          const kind = custom.get(name)?.kind ?? floatKind(name);
          const paired = pair(kind, false);
          const node = paired?.node ?? (current().kind === kind ? current() : create(kind, name));
          captionText(node, arg.text);
          attached = { node, start: node === current() ? undefined : paired?.start ?? pos, end: arg.end };
          if (node !== current()) {
            if (!paired) fragment = { node, start: pos, end: arg.end, caption: true };
            open.push({ node, start: paired?.start ?? pos, body: arg.start + 1, until: arg.end });
          }
        } else if (cmd === 'frametitle' && current().env === 'frame') captionText(current(), arg.text);
        else if (/^(?:figure|algorithm|code|table|object)$/.test(current().kind)) {
          // Keep the actual first caption when a long table repeats a running head.
          if (!current().title) captionText(current(), arg.text);
        }
        continue;
      }
      if (cmd === 'lstinputlisting' || cmd === 'inputminted') {
        const option = group(text, at, '[');
        const langOrFile = group(text, option?.end ?? at);
        const arg = cmd === 'inputminted' && langOrFile ? group(text, langOrFile.end) : langOrFile;
        if (!arg) continue;
        // Record the declaration without following the path to a code file.
        const node = current().kind === 'code' ? current() : create('code', cmd);
        if (option) objectOptions(node, option.text);
        const start = node === current() ? undefined : pos;
        if (start !== undefined) {
          node.endLine = lineAt(arg.end - 1);
          excerpt(node, start, arg.end);
        }
        attached = { node, start, end: arg.end };
        commands.lastIndex = arg.end;
        continue;
      }
      if (cmd === 'includegraphics' || cmd === 'includesvg') {
        const arg = group(text, skipOptions(text, group(text, at, '<')?.end ?? at));
        if (!arg) continue;
        const image = literalPath(arg.text);
        let inside = inherited?.kind === 'figure';
        if (inherited?.kind === 'figure' && image) {
          const paths = inherited.images ??= [];
          if (paths.length < 9 && !paths.includes(image)) paths.push(image);
        }
        for (const item of open) {
          if (item.node.kind !== 'figure') continue;
          inside = true;
          const paths = item.node.images ??= [];
          if (image && paths.length < 9 && !paths.includes(image)) paths.push(image);
        }
        const paired = pair('figure', true);
        if (!paired && inside && current().kind === 'figure') {
          panel = { parent: current(), start: pos, end: arg.end, line, column: column(), image };
        }
        if (!inside || paired) {
          const node = paired?.node ?? create('figure', cmd);
          if (!paired || !inside) node.env = cmd;
          node.images = image ? [image] : [];
          node.endLine = lineAt(arg.end - 1);
          excerpt(node, paired?.start ?? pos, arg.end);
          attached = { node, start: paired?.start ?? pos, end: arg.end };
          if (!paired) fragment = { node, start: pos, end: arg.end, caption: false };
          else panel = undefined;
        }
        commands.lastIndex = arg.end;
        continue;
      }
      if (cmd === 'tag' || cmd === 'notag' || cmd === 'nonumber') {
        const target = current();
        if (target.kind === 'equation') {
          if (cmd === 'tag') {
            const tag = group(text, at);
            if (tag && tag.text.length <= 128) {
              target.tag = detached(tag.text.trim());
              unnumbered.delete(target.id);
            }
          } else if (!target.tag) unnumbered.add(target.id);
        }
        continue;
      }
      if (cmd === 'label') {
        const arg = group(text, skipOptions(text, at));
        if (!arg) { literal('', filePath, line, cmd); continue; }
        const key = arg.text.trim();
        if (!literal(key, filePath, line, cmd)) {
          commands.lastIndex = arg.end;
          continue;
        }
        const attachedTo = attached && pos >= attached.end && spaces(text, attached.end) === pos ? attached.node : undefined;
        let target = attachedTo || active() || inherited;
        if (!target && pos < (attached?.end || 0)) target = attached?.node;
        const start = target ? attached?.node === target ? attached.start : undefined : pos;
        if (!target) target = create('label', cmd, key);
        if (start !== undefined && (attachedTo || start === pos)) {
          target.endLine = lineAt(arg.end - 1);
          excerpt(target, start, arg.end);
        }
        const site = define(target, key, filePath, line, column());
        if (site) {
          site.endLine = lineAt(arg.end - 1);
          site.endColumn = site.endLine === line
            ? site.column + arg.end - pos : arg.end - text.lastIndexOf('\n', arg.end - 1);
        }
        attached = { node: target, start, end: Math.max(arg.end, attached?.node === target ? attached.end : 0) };
        commands.lastIndex = arg.end;
        continue;
      }
      const command = match[0].slice(1);
      const evidenceText = (end: number) => evidence.length >= 1200 || end - pos > 120
        ? undefined : detached(raw.slice(pos, end));
      if (refCommand.test(cmd)) {
        const arg = cmd === 'hyperref' ? group(text, at, '[') : group(text, skipOptions(text, at));
        if (!arg) {
          // The four-brace external form of hyperref has no local label.
          if (cmd !== 'hyperref' || !group(text, at)) literal('', filePath, line, cmd);
          continue;
        }
        const scope = open.at(-1);
        const kind = scope?.proofRef === pos ? 'proof' : 'ref';
        cite(current(), kind, filePath, line, column(), command, arg.text, evidenceText(arg.end));
        if (cmd.endsWith('range')) {
          const other = group(text, arg.end);
          if (other) cite(current(), kind, filePath, line, column(), command, other.text, evidenceText(other.end));
          else literal('', filePath, line, cmd);
        }
      } else if (citeCommand.test(cmd) || mergedKeys === 'mcite' && cmd === 'mciteSubRef') {
        const multi = /cites$/i.test(cmd);
        let next = multi ? skipOptions(text, at, '(') : at;
        const firstArg = next;
        do {
          let arg = group(text, skipOptions(text, next));
          if (arg && /volcites?$/i.test(cmd)) arg = group(text, skipOptions(text, arg.end));
          if (!arg) {
            // A multi-cite may finish normally after a full group, but
            // another note or brace announces an incomplete next group.
            if (next === firstArg || /^[\[{]$/.test(text[spaces(text, next)] ?? '')) literal('', filePath, line, cmd);
            break;
          }
          cite(current(), 'cite', filePath, line, column(), command, arg.text, evidenceText(arg.end));
          next = arg.end;
        } while (multi && evidence.length < maxLinks);
      }
    }
    closeInline(last);
    while (open.length) finish(last);
    const endLine = lineAt(last);
    occurrences.leave(filePath);
    for (const entry of pending.values()) {
      recordIssue(coverage, { filePath, line: entry.line, reason: 'dynamic', command: entry.command });
      graph.truncated = true;
    }
    if (isRoot) root.endLine = endLine;
    for (const { node } of sections) if (node.filePath === filePath) node.endLine = endLine;
  }

  const main = files.get(pathKey(rootPath));
  if (main) visit(main, 0);
  else {
    recordIssue(coverage, { filePath: rootPath, line: 1, reason: 'unlinked' });
    graph.truncated = true;
  }
  const { repeated } = occurrences;
  if (repeated.size) {
    for (const node of graph.nodes) {
      for (const site of node.labelSites ?? []) if (repeated.has(site.filePath ?? node.filePath)) labels.set(site.key, null);
    }
  }

  // Follow only explicitly cited entries and their bibliography fields. A large
  // shared library contributes no disconnected nodes or uncited paper titles.
  const bibFiles = input.bibFiles?.slice(0, maxFiles).filter(file => {
    const key = pathKey(file.filePath);
    return (!unknownLibrary && !bibPaths.size) || bibPaths.has(key) || bibPaths.has(rootDir + key);
  });
  if ((input.bibFiles?.length || 0) > maxFiles) graph.truncated = true;
  if (bibFiles?.length && evidence.some(link => link.kind === 'cite')) {
    const entries = indexBib(bibFiles, graph);
    const seen = new Set<string>();
    for (const { kind, key } of evidence) {
      if (kind === 'ref' || kind === 'proof' || seen.has(key)) continue;
      seen.add(key);
      const entry = entries.get(key);
      if (entry === undefined) continue;
      if (entry === null || references.has(key)) { references.set(key, null); continue; }
      if (graph.nodes.length >= maxNodes) { graph.truncated = true; break; }
      const { node, links } = readBib(entry, key, graph);
      const item = add(node, root);
      references.set(key, item.id);
      for (const link of links) {
        const relation = link.command.toLowerCase() === 'related' ? 'related' : 'crossref';
        cite(item, relation, item.filePath, link.line, link.column, link.command, link.key);
      }
    }
  }
  for (const node of graph.nodes) {
    const caption = captionRefs.size && captionRefs.get(node.id);
    if (caption) {
      node.title = plain(caption.replace(/\\\\|\\((?:eq|page)?ref)\*?\s*\{([^{}]+)\}/g,
        (original, command: string, target: string) => {
          const id = command && labels.get(target.trim());
          if (!id || unnumbered.has(id)) return original;
          const entry = input.aux!.get(target.trim());
          const actual = (command === 'pageref' ? entry?.pageText : entry?.numberText)?.trim();
          if (!actual || actual.length > 64 || /[\\{}]/.test(actual)) return original;
          return command === 'eqref' ? '(' + actual + ')' : actual;
        }));
    }
    if (node.labelSites && input.aux && !unnumbered.has(node.id)) {
      let first: typeof node.labelSites[number] | undefined, title: string | undefined, conflict = false;
      for (const site of node.labelSites) {
        const { key } = site;
        const record = input.aux.get(key);
        if (!record || labels.get(key) !== node.id) continue;
        site.number = record.numberText?.trim() || undefined;
        site.page = record.pageText?.trim() || undefined;
        if (!first) { first = site; title = record.titleText; }
        else if (site.number !== first.number || site.page !== first.page) conflict = true;
      }
      // Different counters on an unsplittable object must stay per-label.
      if (first && !conflict) {
        node.number = first.number;
        node.page = first.page;
        if (title && !node.title) node.title = plain(title);
      }
    }
    node.title ||= node.key || nodeLabel(node, lang);
  }
  for (const event of evidence) {
    const { from, kind, filePath, line, column, key } = event;
    const to = (kind === 'ref' || kind === 'proof' ? labels : references).get(key);
    if (to) graph.edges.push({ ...event, to, origin: 'explicit',
      kind: kind === 'proof' && !propositions.has(to) ? 'ref' : kind });
    else graph.unresolved.push({ from, kind, filePath, line, column, key, reason: to === null ? 'ambiguous' : 'missing' });
  }
  if (graph.truncated && coverage.complete) recordIssue(coverage, { reason: 'budget', filePath: rootPath, line: 1 });
  if (!coverage.complete || coverage.scope === 'compile' && coverage.excludedFiles.length) {
    for (const item of graph.unresolved) if (item.reason === 'missing') item.uncertain = true;
  }
  return graph;
}
