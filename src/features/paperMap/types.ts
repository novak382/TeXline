import type { AuxLabelRecord } from '../../pdf/pointToCite';

export type PaperLang = 'zh' | 'en';
export type PaperKind = 'document' | 'section' | 'figure' | 'table' | 'algorithm' | 'code' | 'footnote' |
  'equation' | 'theorem' | 'proof' | 'quote' | 'reference' | 'label' | 'object';
export interface PaperNode {
  id: string;
  kind: PaperKind;
  title: string;
  filePath: string;
  startLine: number;
  startColumn?: number;
  endColumn?: number; // 1-based, exclusive
  row?: number; // 1-based row within a display
  tag?: string;
  labelSites?: {
    key: string; filePath?: string; line: number; column: number;
    endLine?: number; endColumn?: number; number?: string; page?: string;
  }[];
  displayKind?: string;
  endLine: number;
  parentId?: string;
  level?: number;
  env?: string;
  label?: string;
  labels?: string[];
  key?: string;
  number?: string;
  page?: string;
  summary?: string;
  snippet?: string;
  mathTex?: string;
  images?: string[];
  bib?: { author?: string; year?: string; venue?: string; doi?: string };
}
export type PaperEdgeKind = 'contains' | 'ref' | 'cite' | 'crossref' | 'proof' | 'related';
export interface PaperEdge {
  from: string;
  to: string;
  kind: PaperEdgeKind;
  origin: 'structural' | 'explicit' | 'inferred';
  filePath: string;
  line: number;
  column?: number;
  excerpt?: string;
  command?: string;
  key?: string;
}
export type ProjectScope = 'project' | 'compile';
export interface ProjectIssue {
  reason: 'unread' | 'dynamic' | 'conditional' | 'cycle' | 'repeated' | 'budget' | 'unlinked' | 'ambiguous' | 'local';
  filePath: string;
  line: number;
  command?: string;
  target?: string;
}
export interface ProjectCoverage {
  scope: ProjectScope;
  complete: boolean;
  files: string[];
  activeFiles: string[];
  excludedFiles: string[];
  conditionalFiles: string[];
  issues: ProjectIssue[];
  omittedIssues: number;
}
export interface PaperGraph {
  rootPath: string;
  title: string;
  nodes: PaperNode[];
  edges: PaperEdge[];
  unresolved: { from: string; kind: PaperEdgeKind; filePath: string; line: number; column?: number; key: string; reason: 'missing' | 'ambiguous'; uncertain?: boolean }[];
  truncated: boolean;
  coverage?: ProjectCoverage;
  sourceRevision?: string;
  numberingStatus?: 'available' | 'stale' | 'unavailable';
  graphicsPaths?: string[];
}
export interface PaperInput {
  scope?: ProjectScope;
  files: { filePath: string; text: string }[];
  bibFiles?: { filePath: string; text: string }[];
  rootPath: string;
  lang: PaperLang;
  aux?: ReadonlyMap<string, AuxLabelRecord> | null;
}
export type PaperLevel = 'overview' | 'relations' | 'source';
export interface ContentOptions {
  lang: PaperLang;
  rootPath: string;
  signal: AbortSignal;
  mode: 'focus' | 'peek' | 'satellite';
  graphicsPaths?: string[];
  width?: number;
  height?: number;
}
export type MountContent = (host: HTMLElement, node: PaperNode, opts: ContentOptions) => () => void;
