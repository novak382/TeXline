import { tr } from '../../ui/i18n';
import { validSourceText } from '../../editor/sourceRanges';
export interface ReviewActor { id: string; display: string; }
export interface TextAnchor {
  docRelPath: string;
  from: number;
  to: number;
  quote: string;
  prefix: string;
  suffix: string;
  lineHint: number;
}
export interface CommentReply { id: string; actor: ReviewActor; at: string; body: string; }
export interface CommentThread {
  id: string;
  anchor: TextAnchor;
  actor: ReviewActor;
  at: string;
  body: string;
  resolved: boolean;
  replies: CommentReply[];
  updatedAt: string;
}
export type SuggestionSource = 'author' | 'external' | 'git' | 'agent';
export interface SuggestedEdit {
  id: string;
  source: SuggestionSource;
  actor: ReviewActor;
  at: string;
  anchor: TextAnchor;
  oldText: string;
  replacement: string;
  note?: string;
  status: 'pending' | 'accepted' | 'rejected';
  updatedAt: string;
}
export interface MilestoneFileRef { relPath: string; size: number; sha256: string; }
export interface MilestoneSnapshot {
  id: string;
  name: string;
  actor: ReviewActor;
  at: string;
  rootRelPath: string;
  files: MilestoneFileRef[];
}
export interface ReviewBundle {
  v: 1;
  exportedAt: string;
  actor: ReviewActor;
  rootRelPath: string;
  comments: CommentThread[];
  suggestions: SuggestedEdit[];
}
export interface ResolvedAnchor { status: 'anchored' | 'detached'; from: number; to: number; line: number; }

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const VALID_SOURCES: readonly SuggestionSource[] = ['author', 'external', 'git', 'agent'];
const VALID_STATUSES = ['pending', 'accepted', 'rejected'] as const;
const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escHtml = (raw: string): string => String(raw).replace(/[&<>"']/g, (c) => HTML_ESC[c]);
export const normalizeLf = (s: string): string => s.replace(/\r\n?/g, '\n');

export function makeReviewId(prefix = 'rev'): string {
  const safe = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'rev';
  return `${safe}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function sanitizeReviewId(raw: unknown, prefix = 'rev'): string {
  return typeof raw === 'string' && SAFE_ID_RE.test(raw) ? raw : makeReviewId(prefix);
}

export function isSafeRelPath(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw || raw.length > 260) return false;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes(':')) return false;
  return raw.split(/[\\/]/).every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

const asObj = (raw: unknown): Record<string, unknown> | null =>
  raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
const cleanIso = (v: unknown, fallback: string): string => (typeof v === 'string' ? v.slice(0, 48) : fallback);

export function sanitizeActor(raw: unknown): ReviewActor {
  const o = asObj(raw) || {};
  const display = typeof o.display === 'string' && o.display.trim() ? o.display.trim().slice(0, 64) : 'Author';
  return { id: sanitizeReviewId(o.id, 'usr'), display };
}

export function sanitizeTextAnchor(raw: unknown): TextAnchor | null {
  const o = asObj(raw);
  if (!o || !isSafeRelPath(o.docRelPath)) return null;
  const from = typeof o.from === 'number' && Number.isFinite(o.from) && o.from >= 0 ? Math.floor(o.from) : 0;
  const to = typeof o.to === 'number' && Number.isFinite(o.to) && o.to >= from ? Math.floor(o.to) : from;
  const lineHint = typeof o.lineHint === 'number' && Number.isFinite(o.lineHint) && o.lineHint >= 1 ? Math.floor(o.lineHint) : 1;
  return {
    docRelPath: o.docRelPath.replace(/\\/g, '/'),
    from,
    to,
    quote: typeof o.quote === 'string' ? o.quote.slice(0, 262144) : '',
    prefix: typeof o.prefix === 'string' ? o.prefix.slice(0, 128) : '',
    suffix: typeof o.suffix === 'string' ? o.suffix.slice(0, 128) : '',
    lineHint,
  };
}

export function sanitizeCommentThread(raw: unknown): CommentThread | null {
  const o = asObj(raw);
  if (!o) return null;
  const anchor = sanitizeTextAnchor(o.anchor);
  if (!anchor || typeof o.body !== 'string' || !o.body.trim()) return null;
  const at = cleanIso(o.at, new Date().toISOString());
  const replies: CommentReply[] = [];
  for (const r of Array.isArray(o.replies) ? o.replies : []) {
    const ro = asObj(r);
    if (!ro || typeof ro.body !== 'string' || !ro.body.trim()) continue;
    replies.push({ id: sanitizeReviewId(ro.id, 'rep'), actor: sanitizeActor(ro.actor), at: cleanIso(ro.at, at), body: ro.body.slice(0, 65536) });
  }
  return {
    id: sanitizeReviewId(o.id, 'cmt'),
    anchor,
    actor: sanitizeActor(o.actor),
    at,
    updatedAt: cleanIso(o.updatedAt, at),
    body: o.body.slice(0, 65536),
    resolved: Boolean(o.resolved),
    replies,
  };
}

export function sanitizeSuggestedEdit(raw: unknown): SuggestedEdit | null {
  const o = asObj(raw);
  if (!o) return null;
  const source = asObj(o.anchor);
  const anchor = sanitizeTextAnchor(o.anchor);
  if (!source || !anchor || typeof o.oldText !== 'string' || typeof o.replacement !== 'string' ||
      o.oldText.length > 262144 || o.replacement.length > 262144 ||
      !validSourceText(o.oldText) || !validSourceText(o.replacement) ||
      source.from !== anchor.from || source.to !== anchor.to || !Number.isSafeInteger(anchor.to) ||
      source.quote !== o.oldText || anchor.to - anchor.from !== o.oldText.length ||
      source.prefix !== anchor.prefix || source.suffix !== anchor.suffix ||
      !VALID_STATUSES.includes(o.status as SuggestedEdit['status'])) return null;
  const at = cleanIso(o.at, new Date().toISOString());
  return {
    id: sanitizeReviewId(o.id, 'chg'),
    source: VALID_SOURCES.includes(o.source as SuggestionSource) ? (o.source as SuggestionSource) : 'external',
    actor: sanitizeActor(o.actor),
    at,
    updatedAt: cleanIso(o.updatedAt, at),
    anchor,
    oldText: o.oldText,
    replacement: o.replacement,
    note: typeof o.note === 'string' ? o.note.slice(0, 240) : undefined,
    status: o.status as SuggestedEdit['status'],
  };
}

export function sanitizeMilestoneSnapshot(raw: unknown): MilestoneSnapshot | null {
  const o = asObj(raw);
  if (!o || !isSafeRelPath(o.rootRelPath) || !Array.isArray(o.files)) return null;
  const files: MilestoneFileRef[] = [];
  for (const f of o.files) {
    const fo = asObj(f);
    if (!fo || !isSafeRelPath(fo.relPath) || typeof fo.sha256 !== 'string' || !SHA256_RE.test(fo.sha256)) continue;
    files.push({
      relPath: fo.relPath.replace(/\\/g, '/'),
      size: typeof fo.size === 'number' && Number.isFinite(fo.size) && fo.size >= 0 ? Math.floor(fo.size) : 0,
      sha256: fo.sha256.toLowerCase(),
    });
  }
  if (!files.length) return null;
  return {
    id: sanitizeReviewId(o.id, 'ms'),
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 120) : 'Milestone',
    actor: sanitizeActor(o.actor),
    at: cleanIso(o.at, new Date().toISOString()),
    rootRelPath: o.rootRelPath.replace(/\\/g, '/'),
    files,
  };
}

export function lineNumberAtOffset(text: string, offset: number): number {
  const end = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function createTextAnchor(docText: string, from: number, to: number, docRelPath: string): TextAnchor {
  const a = Math.max(0, Math.min(from, docText.length));
  const b = Math.max(a, Math.min(to, docText.length));
  return {
    docRelPath: docRelPath.replace(/\\/g, '/'),
    from: a,
    to: b,
    quote: docText.slice(a, b),
    prefix: docText.slice(Math.max(0, a - 48), a),
    suffix: docText.slice(b, Math.min(docText.length, b + 48)),
    lineHint: lineNumberAtOffset(docText, a),
  };
}

// Fuzzy anchors are useful for reading comments. A proposed source edit needs
// its entire recorded context, including both sides of an insertion, exactly once.
export function resolveSuggestionAnchor(docText: string, item: SuggestedEdit): ResolvedAnchor {
  const { anchor, oldText } = item;
  const detached: ResolvedAnchor = { status: 'detached', from: -1, to: -1, line: anchor.lineHint };
  if (anchor.quote !== oldText || anchor.to - anchor.from !== oldText.length) return detached;
  const block = anchor.prefix + oldText + anchor.suffix;
  const first = docText.indexOf(block);
  if (first < 0 || docText.indexOf(block, first + 1) >= 0 && block.length > 0) return detached;
  const from = first + anchor.prefix.length, to = from + oldText.length;
  if ((!anchor.prefix && from !== 0) || (!anchor.suffix && to !== docText.length)) return detached;
  return { status: 'anchored', from, to, line: lineNumberAtOffset(docText, from) };
}

function matchRun(docText: string, idx: number, expected: string, backward: boolean): number {
  if (!expected) return 0;
  let score = 0;
  const max = Math.min(expected.length, backward ? idx : docText.length - idx);
  for (let i = 0; i < max; i++) {
    const a = backward ? docText[idx - 1 - i] : docText[idx + i];
    const b = backward ? expected[expected.length - 1 - i] : expected[i];
    if (a === b) score++; else break;
  }
  return score;
}

export function resolveTextAnchor(docText: string, anchor: TextAnchor): ResolvedAnchor {
  const detached = (): ResolvedAnchor => ({ status: 'detached', from: -1, to: -1, line: anchor.lineHint });
  const anchored = (from: number, to: number): ResolvedAnchor => ({ status: 'anchored', from, to, line: lineNumberAtOffset(docText, from) });

  if (!anchor.quote && !anchor.prefix && !anchor.suffix) {
    return !docText && anchor.from === 0 && anchor.to === 0 ? anchored(0, 0) : detached();
  }

  // Exact offset fast path only when strictly unique in docText
  if (anchor.from >= 0 && anchor.to >= anchor.from && anchor.to <= docText.length && docText.slice(anchor.from, anchor.to) === anchor.quote) {
    if (anchor.quote) {
      const first = docText.indexOf(anchor.quote);
      if (first === anchor.from && docText.indexOf(anchor.quote, first + 1) === -1) return anchored(anchor.from, anchor.to);
    } else {
      const needP = Math.min(8, anchor.prefix.length);
      const needS = Math.min(8, anchor.suffix.length);
      const pOk = !anchor.prefix || matchRun(docText, anchor.from, anchor.prefix, true) >= needP;
      const sOk = !anchor.suffix || matchRun(docText, anchor.to, anchor.suffix, false) >= needS;
      const pTail = anchor.prefix.slice(-24);
      const boundary = pTail + anchor.suffix.slice(0, 24);
      const bStart = anchor.from - pTail.length;
      const unique = boundary.length < 6 || (docText.indexOf(boundary) === bStart && docText.indexOf(boundary, bStart + 1) === -1);
      if ((needP > 0 || needS > 0) && pOk && sOk && unique) return anchored(anchor.from, anchor.to);
    }
  }

  if (!anchor.quote) {
    const pTail = anchor.prefix.slice(-24);
    const combined = pTail + anchor.suffix.slice(0, 24);
    if (combined.length >= 6) {
      const first = docText.indexOf(combined);
      if (first >= 0 && docText.indexOf(combined, first + 1) === -1) return anchored(first + pTail.length, first + pTail.length);
    }
    return detached();
  }

  const cands: { from: number; to: number; score: number }[] = [];
  for (let pos = 0; pos <= docText.length;) {
    const idx = docText.indexOf(anchor.quote, pos);
    if (idx === -1) break;
    const end = idx + anchor.quote.length;
    cands.push({ from: idx, to: end, score: matchRun(docText, idx, anchor.prefix, true) + matchRun(docText, end, anchor.suffix, false) });
    if (cands.length > 64) return detached();
    pos = idx + 1;
  }

  if (cands.length === 1) return anchored(cands[0].from, cands[0].to);
  if (cands.length > 1) {
    cands.sort((a, b) => b.score - a.score);
    if (cands[0].score >= 8 && cands[0].score > cands[1].score + 4) return anchored(cands[0].from, cands[0].to);
  }
  return detached();
}

export function formatRelativeTime(iso: string, lang: 'zh' | 'en'): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return tr(lang, 'review.justNow');
  if (s < 3600) return tr(lang, 'review.mAgo', { v0: Math.floor(s / 60) });
  if (s < 86400) return tr(lang, 'review.hAgo', { v0: Math.floor(s / 3600) });
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
