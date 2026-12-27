import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath, joinPlatformPath, normalizePathForCompare } from '../../bridge/platform';
import type { PaperGraph, PaperInput, ProjectIssue } from './types';
import { buildPaperGraph } from './graph';
import { bibliographySources, magicRootPath, maskTex, recordIssue } from './texScan';

interface Snapshot extends Pick<PaperInput, 'lang' | 'rootPath' | 'aux' | 'scope'> {
  active: string;
  workspace?: string;
  compiledPdfPath?: string;
  current: () => boolean;
  readBuffer: (path: string) => string | undefined;
  indexed?: string[];
  cached: (path: string) => string | undefined;
}

// Pagination freshness only, never a write token. Feed UTF-16 directly and
// frame each value by length. Do not concatenate the project's source texts.
function revision(files: PaperInput['files'], bibs: PaperInput['files']): string {
  let a = 2166136261, b = 5381;
  function add(value: string) {
    a = Math.imul(a ^ value.length, 16777619);
    b = Math.imul(b, 33) ^ value.length;
    for (let i = 0; i < value.length; i++) {
      const ch = value.charCodeAt(i);
      a = Math.imul(a ^ ch, 16777619);
      b = Math.imul(b, 33) ^ ch;
    }
  }
  for (const list of [files, bibs]) {
    for (const file of list) { add(file.filePath); add(file.text); }
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

// A case-sensitive volume can contain both Draft/ and draft/. A validated
// path must never pick up another open buffer merely because its case differs.
export function paperSnapshotKey(workspace?: string): (path: string) => string {
  if (workspace === undefined) return path => path.startsWith('/') ? path : normalizePathForCompare(path);
  return path => /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\/g, '/') : path;
}

// A clean active tab says nothing about a closed child edited on disk. Timestamps
// can reject stale numbering, not prove byte identity. Only the host supplies
// the current build path. Never stat a failed or unapproved dependency.
async function currentNumbering(s: Snapshot, files: PaperInput['files'], check: () => void) {
  if (!s.aux?.size || !s.compiledPdfPath) return s.aux;
  const paths = [s.compiledPdfPath, ...files.map(file => file.filePath)];
  let built: number | undefined;
  for (let i = 0; i < paths.length; i += 96) {
    check();
    const batch = paths.slice(i, i + 96);
    const stats = await bridge.invoke<{ exists?: boolean; mtimeMs?: number }[]>('file.statMany', { paths: batch }).catch(() => null);
    check();
    if (!Array.isArray(stats) || stats.length !== batch.length) return null;
    for (const meta of stats) {
      const when = meta?.mtimeMs;
      if (!meta?.exists || !when || !Number.isFinite(when)) return null;
      if (built === undefined) built = when;
      else if (when > built) return null;
    }
  }
  return s.aux;
}

// Tool requests use an independent access-checked snapshot, including buffers
// whose edited contents have never been written back to disk.
export async function loadPaperGraph(s: Snapshot): Promise<PaperGraph> {
  const files: PaperInput['files'] = [], bibFiles: PaperInput['files'] = [];
  const texts = new Map<string, string>();
  const approvedWorkspaceDir = s.workspace;
  const key = paperSnapshotKey(approvedWorkspaceDir);
  const check = () => {
    if (!s.current()) throw new DOMException('Document changed', 'AbortError');
  };
  // An unsaved buffer has no project directory. Never resolve its \input or
  // bibliography relative to the process's current working directory.
  if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(s.rootPath)) {
    check();
    if (approvedWorkspaceDir !== undefined || key(s.active) !== key(s.rootPath)) throw Error('Source unavailable');
    const text = s.readBuffer(s.active);
    if (text === undefined) throw Error('Source unavailable');
    const graph = buildPaperGraph({ rootPath: s.rootPath, files: [{ filePath: s.active, text }], lang: s.lang, scope: s.scope });
    graph.numberingStatus = 'unavailable';
    recordIssue(graph.coverage!, { reason: 'local', filePath: s.active, line: 1 });
    for (const item of graph.unresolved) if (item.reason === 'missing') item.uncertain = true;
    return graph;
  }
  let truncated = false, budget = false, remaining = 16_000_000;
  const issues: ProjectIssue[] = [];
  const read = async (path: string): Promise<string | null> => {
    check();
    if (texts.has(key(path))) return texts.get(key(path))!;
    if (remaining < 1 || texts.size >= 160) { budget = truncated = true; return null; }
    try {
      const draft = s.readBuffer(path);
      let text = draft;
      if (approvedWorkspaceDir !== undefined) {
        if (!approvedWorkspaceDir) throw Error('Workspace required');
        const reply = await bridge.invoke<{ content?: string; ok?: boolean }>('file.read',
          { path, approvedWorkspaceDir, validateOnly: draft !== undefined });
        if (draft === undefined) text = reply.content;
        else if (!reply.ok) throw Error('Access denied');
      } else if (draft === undefined) {
        text = s.cached(path) ?? (await bridge.invoke<{ content: string }>('file.read', { path })).content;
      }
      check();
      if (typeof text !== 'string') { truncated = true; return null; }
      if (text.length > remaining || texts.size >= 160) { budget = truncated = true; return null; }
      remaining -= text.length;
      texts.set(key(path), text);
      return text;
    } catch { check(); truncated = true; return null; }
  };
  const root = await read(s.rootPath);
  if (root === null) throw Error('Source unavailable');
  let paths = s.indexed;
  if (!paths || approvedWorkspaceDir !== undefined || s.scope === 'compile') {
    const { analyzeArticleStructure } = await import('../article/articleManager');
    check();
    const tree = await analyzeArticleStructure(s.rootPath, root, read, {
      scope: s.scope, transient: approvedWorkspaceDir !== undefined,
    });
    paths = tree.files;
    const limit = tree.coverage?.issues.find(issue => issue.reason === 'budget');
    if (limit) { issues.push(limit); budget = truncated = true; }
  }
  const ordered = [...new Set([s.rootPath, ...paths])];
  for (let i = 0; i < ordered.length; i += 12) {
    check();
    const batch = ordered.slice(i, i + 12);
    const contents = await Promise.all(batch.map(read));
    contents.forEach((text, j) => { if (text !== null) files.push({ filePath: batch[j], text }); });
  }
  if (!texts.has(key(s.active)) && await read(s.active) === null) throw Error('Active source unavailable');
  const hint = magicRootPath(s.rootPath, root, () => issues.push({ filePath: s.rootPath, reason: 'ambiguous', line: 1 }));
  if (hint && key(hint) !== key(s.rootPath)) {
    issues.push({ filePath: s.rootPath, reason: 'unlinked', line: 1 });
  } else if (!/\\(?:documentclass\b|begin\s*\{document\})/.test(root)) {
    issues.push({ filePath: s.rootPath, reason: 'local', line: 1 });
  }
  // Do not expose unrelated bibliography files in the same folder.
  const bibs = new Map<string, ProjectIssue>();
  for (const { filePath, text } of files) {
    if (/\.bib$/i.test(filePath)) continue;
    if (!text.includes('bibliography') && !text.includes('bibresource') && !text.includes('refsection')) continue;
    for (const { name, command, line } of bibliographySources(maskTex(text))) {
      const path = joinPlatformPath(dirnamePath(s.rootPath), name);
      if (bibs.has(path)) continue;
      if (bibs.size >= 24) { budget = truncated = true; break; }
      bibs.set(path, { filePath, line, reason: 'unread', command, target: name });
    }
  }
  for (const [filePath, issue] of bibs) {
    const text = await read(filePath);
    if (text !== null) bibFiles.push({ filePath, text });
    else issues.push(issue);
  }
  check();
  const aux = truncated ? null : await currentNumbering(s, [...files, ...bibFiles], check);
  check();
  const graph = buildPaperGraph({ rootPath: s.rootPath, files, bibFiles, lang: s.lang, aux, scope: s.scope });
  graph.numberingStatus = aux?.size ? 'available' : s.aux?.size && s.compiledPdfPath ? 'stale' : 'unavailable';
  const coverage = graph.coverage!;
  if (!coverage.files.some(path => key(path) === key(s.active)) &&
      !coverage.excludedFiles.some(path => key(path) === key(s.active))) {
    issues.push({ filePath: s.active, line: 1, reason: 'unlinked' });
  }
  if (budget && !issues.some(issue => issue.reason === 'budget')) {
    issues.push({ filePath: s.rootPath, line: 1, reason: 'budget' });
  }
  for (const issue of issues) recordIssue(coverage, issue);
  graph.truncated ||= truncated;
  if (!coverage.complete || graph.truncated) {
    coverage.complete = false;
    for (const item of graph.unresolved) if (item.reason === 'missing') item.uncertain = true;
  }
  if (approvedWorkspaceDir !== undefined) graph.sourceRevision = revision(files, bibFiles);
  return graph;
}
