import type { ArticleStructure, ArticleTheoremObj } from '../article/articleManager';
import type { PaperGraph, PaperInput, PaperLang } from './types';
import { nodeLabel } from './nodeLabel';
import './objectSidebar.css';

export type ObjectRow = Pick<ArticleTheoremObj, 'id' | 'filePath' | 'startLine' | 'displayKind' | 'title' | 'label'> & {
  endLine: number;
  startColumn?: number;
  aliases?: string;
  paperId?: string;
  pinId?: string;
};

export interface ObjectSidebarState {
  controller: AbortController;
  generation: number;
  version: number;
  filePath: string;
  rootPath: string;
  aux: PaperInput['aux'];
  lang: PaperLang;
  article: ArticleStructure | null;
  rows?: ObjectRow[];
  ready?: Promise<void>;
}

// Preserve the expansion order of \input, including objects from child files.
// Keep only the strings needed to display, filter and navigate the list.
export function objectRows(graph: PaperGraph, article: ArticleStructure | null, lang: PaperLang): ObjectRow[] {
  const pins = new Map<string, ArticleTheoremObj>();
  const pinKey = (path: string, line: number) => (path || 'untitled.tex').replace(/\\/g, '/').toLowerCase() + ':' + line;
  for (const t of article?.theorems ?? []) pins.set(pinKey(t.filePath, t.startLine), t);
  const rows: ObjectRow[] = [];
  for (const node of graph.nodes) {
    if (node.kind === 'document' || node.kind === 'section' || node.kind === 'label') continue;
    let pin: ArticleTheoremObj | undefined;
    if (pins.size && (node.kind === 'theorem' || node.kind === 'proof')) {
      const key = pinKey(node.filePath, node.startLine);
      pin = pins.get(key);
      if (pin) pins.delete(key);
    }
    const label = node.label || node.key || pin?.label || '';
    const displayKind = nodeLabel(node, lang);
    const title = (node.title !== displayKind && node.title) || pin?.title || label ||
      node.summary?.slice(0, 140) || node.mathTex?.slice(0, 80).replace(/\s+/g, ' ') || '';
    const aliases = node.env === node.kind && !node.bib && (node.labels?.length ?? 0) < 2 ? node.kind :
      [node.kind, node.env, node.labels?.slice(1).join(' '), node.bib?.author, node.bib?.year].join(' ').toLowerCase();
    rows.push({
      id: node.id, paperId: node.id, filePath: node.filePath, startLine: node.startLine, endLine: node.endLine,
      startColumn: node.startColumn, displayKind, title, label, aliases, pinId: pin?.id,
    });
  }
  return rows;
}
