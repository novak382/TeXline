import type { PaperGraph, PaperNode } from '../paperMap/types';

const views = ['outline', 'objects', 'references', 'structure', 'links', 'citations', 'unresolved'] as const;
type View = typeof views[number];
interface PaperQuery {
  view: View;
  key?: string;
  node_id?: string;
  snapshot_id?: string;
  scope?: 'project' | 'compile';
  offset: number;
  limit: number;
}

function invalid(): never {
  throw Object.assign(new Error('Invalid get_paper_map arguments'), { code: 400 });
}

export function parsePaperQuery(args: Record<string, unknown>): PaperQuery {
  if (Array.isArray(args) || Object.keys(args).some(k => !['view', 'key', 'node_id', 'offset', 'limit', 'snapshot_id', 'scope'].includes(k))) invalid();
  const { view = 'outline', key, node_id, offset = 0, limit = 25, snapshot_id, scope = 'project' } = args;
  if (scope !== 'project' && scope !== 'compile') invalid();
  if (!views.includes(view as View) ||
      typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
  for (const [value, max] of [[key, 512], [node_id, 256], [snapshot_id, 128]] as const) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value))) invalid();
  }
  return { view: view as View, key: key as string | undefined, node_id: node_id as string | undefined,
    snapshot_id: snapshot_id as string | undefined, scope, offset, limit };
}

function denied(): never {
  throw Object.assign(new Error('Invalid Paper Map source in approved workspace'), { code: 403 });
}

// Native validation of every source precedes parsing. Avoid exposing absolute
// paths, source snippets, media, markup or other internal fields on the wire.
function relativePaths(workspace: string) {
  const prefix = workspace.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const windows = /^[A-Za-z]:\//.test(prefix);
  if (prefix.startsWith('//') || !workspace || (!windows && !prefix.startsWith('/'))) denied();
  return (filePath: string) => {
    const path = filePath.replace(/\\/g, '/');
    const base = path.slice(0, prefix.length);
    const file = path.slice(prefix.length);
    if ((windows ? base.toLowerCase() !== prefix.toLowerCase() : base !== prefix) ||
        /(?:^|\/)\.{0,2}(?:\/|$)|[:\x00-\x1f]/.test(file) || !/\.(tex|ltx|bib)$/i.test(file)) denied();
    return file;
  };
}

function short(text?: string): string | undefined {
  if (!text || text.length <= 256) return text;
  return text.slice(0, 255).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function nodeRecord(n: PaperNode, relative: ReturnType<typeof relativePaths>, key?: string) {
  const file = relative(n.filePath);
  const bib = n.bib;
  const sites = n.labelSites?.slice(0, 16);
  const matched = key && n.labelSites?.find(site => site.key === key);
  if (matched && sites && !sites.includes(matched)) sites[15] = matched;
  return {
    id: n.id, kind: n.kind, title: short(n.title), env: short(n.env), display_kind: short(n.displayKind),
    file, line: n.startLine, column: n.startColumn ?? (n.kind === 'document' ? 1 : undefined),
    end_line: n.endLine, end_column: n.endColumn, row: n.row, tag: short(n.tag),
    label_sites: sites?.map(s => ({ key: s.key, file: s.filePath ? relative(s.filePath) : file,
      line: s.line, column: s.column, number: short(s.number), page: short(s.page) })),
    numbering_source: n.number || n.page ? 'aux' : undefined,
    parent_id: n.parentId, level: n.level, number: short(n.number), page: short(n.page),
    label: n.label, labels: n.labels?.slice(0, 16), label_count: n.labels?.length, key: n.key,
    bib: bib && { author: short(bib.author), year: short(bib.year), venue: short(bib.venue), doi: short(bib.doi) },
  };
}

function hasKey(node: PaperNode, key: string) {
  return node.key === key || node.label === key || node.labels?.includes(key);
}

// Only paths authorized for this snapshot may be exported. Issues may concern
// a missing, denied or malformed include, so the target itself is optional.
function coverageFor(graph: PaperGraph, relative: ReturnType<typeof relativePaths>) {
  const c = graph.coverage;
  if (!c) return { scope: 'local', complete: false };
  const safe = (path: string) => {
    try { return relative(path); } catch { return undefined; }
  };
  const paths = (files: string[]) => files.map(safe).filter((p): p is string => p !== undefined);
  return {
    scope: c.scope, complete: c.complete && !graph.truncated, files: paths(c.files),
    conditional_files: paths(c.conditionalFiles ?? []),
    active_files: paths(c.activeFiles), excluded_files: paths(c.excludedFiles), omitted_issues: c.omittedIssues,
    issues: c.issues.map(issue => ({
      file: safe(issue.filePath), line: issue.line, reason: issue.reason, command: short(issue.command),
      target: issue.target && !/(?:^|[\\/])\.{0,2}(?:[\\/]|$)|[:\x00-\x1f]/.test(issue.target) ? short(issue.target) : undefined,
    })),
  };
}

// IDs are scoped to one active document and one reader mode. A change in
// auxiliary numbering alone must also invalidate a continuation.
export function paperSnapshotId(graph: PaperGraph, version: string): string | undefined {
  if (!graph.sourceRevision || !version) return;
  let value = 2166136261;
  function add(s?: string) {
    if (s) for (let i = 0; i < s.length; i++) value = Math.imul(value ^ s.charCodeAt(i), 16777619);
    value = Math.imul(value ^ 0xffff, 16777619);
  }
  for (const node of graph.nodes) {
    if (node.number || node.page) { add(node.id); add(node.number); add(node.page); }
    for (const site of node.labelSites ?? []) if (site.number || site.page) { add(site.key); add(site.number); add(site.page); }
  }
  add(JSON.stringify(graph.coverage));
  return [version, graph.coverage?.scope, graph.sourceRevision, (value >>> 0).toString(36)].join('.');
}

// Keep the original active-file outline shape. Build from the same validated
// snapshot as Paper Map rather than mixing the UI's asynchronous caches.
export function queryActiveStructure(graph: PaperGraph, workspace: string, active: string) {
  const relative = relativePaths(workspace);
  const file = relative(active);
  const outline = [], labels = [], citations = [];
  for (const n of graph.nodes) {
    const path = relative(n.filePath);
    if (n.kind === 'reference' && n.key) citations.push({
      key: n.key, title: short(n.title), author: short(n.bib?.author), year: short(n.bib?.year),
      venue: short(n.bib?.venue), file: path, line: n.startLine, column: n.startColumn, node_id: n.id,
    });
    if (file === path && n.kind === 'section') outline.push({
      level: n.level, title: short(n.title), line: n.startLine, endLine: n.endLine, cmd: n.env || '',
      column: n.startColumn, node_id: n.id,
    });
    for (const site of n.labelSites ?? []) {
      if ((site.filePath ? relative(site.filePath) : path) !== file) continue;
      labels.push({
        name: site.key, line: site.line, column: site.column, number: site.number || '', page: site.page,
        kind: n.kind, node_id: n.id,
      });
    }
    if (path === file && !n.labelSites?.length) for (const name of n.labels ?? []) labels.push({
      name, line: n.startLine, column: n.startColumn, number: n.number || '', page: n.page,
      kind: n.kind, node_id: n.id,
    });
  }
  labels.sort((a,b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  return { file: active, root: relative(graph.rootPath), outline, labels, citations,
    coverage: coverageFor(graph, relative), truncated: graph.truncated };
}

/** One bounded projection of the same snapshot as the editor. Never cache a manuscript here. */
export function queryPaperMap(graph: PaperGraph, workspace: string, query: PaperQuery): Record<string, unknown> {
  const { view, node_id, key, offset, limit } = query;
  const relative = relativePaths(workspace);
  const root = relative(graph.rootPath);
  const nodes: ReturnType<typeof nodeRecord>[] = [];
  const edges: Record<string, unknown>[] = [];
  const unresolved: Record<string, unknown>[] = [];
  const endpoints = new Set<string>();
  // Containment has no citation key of its own. Match the contained object.
  const children = view === 'structure' && key
    ? new Set(graph.nodes.filter(n => hasKey(n, key)).map(n => n.id)) : null;
  const counts = { sections: 0, objects: 0, references: 0, structure: 0, links: 0, citations: 0, unresolved: graph.unresolved.length };
  let total = 0;
  function onPage() {
    const index = total++;
    return index >= offset && index < offset + limit;
  }
  for (const e of graph.edges) {
    const structural = e.origin === 'structural' && e.kind === 'contains';
    const explicit = e.origin === 'explicit' && e.kind !== 'contains' && !!e.command && !!e.key;
    if (!structural && !explicit) continue;
    const citation = explicit && (e.kind === 'cite' || e.kind === 'crossref' || e.kind === 'related');
    if (structural) counts.structure++;
    if (explicit) counts.links++;
    if (citation) counts.citations++;
    if (!(view === 'structure' && structural || view === 'links' && explicit || view === 'citations' && citation)) continue;
    if (node_id && e.from !== node_id && e.to !== node_id) continue;
    if (children ? !children.has(e.to) : key && key !== e.key) continue;
    if (!onPage()) continue;
    edges.push({
      from: e.from, to: e.to, origin: e.origin, kind: e.kind, file: relative(e.filePath),
      line: e.line, column: e.column, command: short(e.command), key: e.key,
    });
    endpoints.add(e.from);
    endpoints.add(e.to);
  }
  if (view === 'unresolved') {
    for (const e of graph.unresolved) {
      if (node_id && e.from !== node_id) continue;
      if (key && key !== e.key) continue;
      if (!onPage()) continue;
      unresolved.push({ from: e.from, kind: e.kind, key: e.key, file: relative(e.filePath), line: e.line, column: e.column,
        reason: e.reason, uncertain: e.uncertain || (e.reason === 'missing' && (graph.truncated || !graph.coverage?.complete)) });
      endpoints.add(e.from);
    }
  }
  for (const n of graph.nodes) {
    const group = n.kind === 'section' || n.kind === 'document' ? 'outline' : n.kind === 'reference' ? 'references' : 'objects';
    if (n.kind === 'section') counts.sections++;
    if (group !== 'outline') counts[group]++;
    if (group === view) {
      if (node_id && node_id !== n.id) continue;
      if (key && !hasKey(n, key)) continue;
      if (!onPage()) continue;
    } else if (!endpoints.delete(n.id)) continue;
    nodes.push(nodeRecord(n, relative, key));
  }
  if (endpoints.size) denied();
  return {
    view, root, title: short(graph.title), counts, nodes, edges, unresolved, inferred_included: false,
    coverage: coverageFor(graph, relative),
    truncated: graph.truncated, total, offset, limit, next_offset: offset + limit < total ? offset + limit : null,
  };
}
