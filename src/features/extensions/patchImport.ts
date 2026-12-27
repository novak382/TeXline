import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, tr } from '../../ui/i18n';
import type { VerifiedAgentPatch } from '../agent/agentProtocol';

export interface ParsedUnifiedHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  oldLines: string[];
  newLines: string[];
  oldNoNewline: boolean;
  newNoNewline: boolean;
  filePath?: string;
  header: string;
}

export interface MatchedPatchHunk {
  hunk: ParsedUnifiedHunk;
  ok: boolean;
  reason?: string;
  patch?: VerifiedAgentPatch;
}

function cleanDiffFilePath(raw: string): string {
  const token = raw.trim().split('\t')[0].trim().replace(/^"|"$/g, '');
  if (token === '/dev/null') return '';
  return token.replace(/\\/g, '/');
}

export function parseUnifiedDiff(diffText: string): ParsedUnifiedHunk[] {
  const lines = diffText.replace(/\r\n?/g, '\n').split('\n');
  const hunks: ParsedUnifiedHunk[] = [];
  let curFile = '';
  let oldFile = '';
  let awaitingHeaders = false, awaitingHunk = false;
  let cur: ParsedUnifiedHunk | null = null;
  let oldRem = 0, newRem = 0;
  let lastSide: ' ' | '-' | '+' | '' = '';

  const flushCur = () => {
    if (cur && (cur.oldLines.length > 0 || cur.newLines.length > 0)) hunks.push(cur);
    cur = null; oldRem = 0; newRem = 0; lastSide = '';
  };

  for (const line of lines) {
    if (cur && (oldRem > 0 || newRem > 0)) {
      if (line.startsWith('\\ No newline at end of file')) {
        if (!lastSide || lastSide === ' ' || (lastSide === '-' ? oldRem || cur.oldNoNewline : newRem || cur.newNoNewline)) return [];
        if (lastSide === '-') cur.oldNoNewline = true;
        else cur.newNoNewline = true;
        continue;
      }
      if (line.startsWith(' ') && oldRem > 0 && newRem > 0) {
        cur.oldLines.push(line.slice(1));
        cur.newLines.push(line.slice(1));
        oldRem--; newRem--; lastSide = ' ';
        continue;
      }
      if (line.startsWith('-') && oldRem > 0) {
        cur.oldLines.push(line.slice(1));
        oldRem--; lastSide = '-';
        continue;
      }
      if (line.startsWith('+') && newRem > 0) {
        cur.newLines.push(line.slice(1));
        newRem--; lastSide = '+';
        continue;
      }
      // A truncated hunk can otherwise turn a replacement into a deletion.
      return [];
    } else if (cur && line.startsWith('\\ No newline at end of file')) {
      if (!lastSide || (lastSide !== '+' && cur.oldNoNewline) || (lastSide !== '-' && cur.newNoNewline)) return [];
      if (lastSide === '-' || lastSide === ' ') cur.oldNoNewline = true;
      if (lastSide === '+' || lastSide === ' ') cur.newNoNewline = true;
      continue;
    }

    if (line.startsWith('diff ')) {
      if (oldFile || awaitingHeaders || awaitingHunk) return [];
      flushCur(); curFile = ''; awaitingHeaders = true;
      continue;
    }
    if (line.startsWith('--- ')) {
      if (oldFile || awaitingHunk) return [];
      flushCur();
      oldFile = cleanDiffFilePath(line.slice(4));
      if (!oldFile) return [];
      continue;
    }
    if (line.startsWith('+++ ')) {
      flushCur();
      const f = cleanDiffFilePath(line.slice(4));
      if (!oldFile || !f) return [];
      const gitPaths = oldFile.startsWith('a/') && f.startsWith('b/');
      curFile = gitPaths ? f.slice(2) : f;
      if (!curFile || curFile !== (gitPaths ? oldFile.slice(2) : oldFile)) return [];
      oldFile = '';
      awaitingHeaders = false;
      awaitingHunk = true;
      continue;
    }
    const hm = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/.exec(line);
    if (hm) {
      flushCur();
      const oldStart = parseInt(hm[1], 10);
      const oldCount = hm[2] !== undefined ? parseInt(hm[2], 10) : 1;
      const newStart = parseInt(hm[3], 10);
      const newCount = hm[4] !== undefined ? parseInt(hm[4], 10) : 1;
      if (oldFile || awaitingHeaders || ![oldStart, oldCount, newStart, newCount].every(Number.isSafeInteger) ||
          (!oldCount && !newCount) || (oldCount && !oldStart) || (newCount && !newStart)) return [];
      awaitingHunk = false;
      cur = {
        oldStart, oldCount, newStart, newCount,
        oldLines: [], newLines: [],
        oldNoNewline: false, newNoNewline: false,
        filePath: curFile || undefined,
        header: line.trim(),
      };
      oldRem = oldCount;
      newRem = newCount;
      lastSide = '';
    } else if (line.startsWith('@@') || (cur && /^[-+ \\]/.test(line))) {
      return [];
    }
  }
  if (oldRem || newRem || oldFile || awaitingHeaders || awaitingHunk) return [];
  flushCur();
  return hunks;
}

export function matchUnifiedHunksToDoc(
  docText: string,
  hunks: ParsedUnifiedHunk[],
  lang: Lang,
  activeFileRelOrName?: string,
): MatchedPatchHunk[] {
  const eol = docText.includes('\r\n') ? '\r\n' : '\n';
  const rawLines: { text: string; from: number; to: number; hasNl: boolean }[] = [];
  if (docText.length > 0) {
    let cursor = 0;
    while (cursor < docText.length) {
      const nl = docText.indexOf('\n', cursor);
      if (nl < 0) {
        const text = docText.slice(cursor).replace(/\r$/, '');
        rawLines.push({ text, from: cursor, to: docText.length, hasNl: false });
        break;
      }
      const text = docText.slice(cursor, nl).replace(/\r$/, '');
      rawLines.push({ text, from: cursor, to: nl + 1, hasNl: true });
      cursor = nl + 1;
    }
  }
  const en = lang === 'en';
  const usedRanges: { from: number; to: number }[] = [];
  const activeNorm = (activeFileRelOrName || '').replace(/\\/g, '/').toLowerCase();

  return hunks.map((hunk) => {
    if (hunk.filePath && activeNorm) {
      const hNorm = hunk.filePath.replace(/\\/g, '/').toLowerCase();
      const absolute = /^(?:[a-z]:\/|\/)/.test(activeNorm);
      if (hNorm !== activeNorm && !(absolute && activeNorm.endsWith('/' + hNorm))) {
        return { hunk, ok: false, reason: tr(en ? 'en' : 'zh', 'patch.targetsDifferentFile', { filePath: hunk.filePath }) };
      }
    }
    const oldBlock = hunk.oldLines;
    if (oldBlock.length !== hunk.oldCount || hunk.newLines.length !== hunk.newCount)
      return { hunk, ok: false, reason: tr(lang, 'patch.noValidUnifiedDiff') };
    if (!oldBlock.length) {
      if (hunk.oldStart < 0 || hunk.oldStart > rawLines.length) {
        return { hunk, ok: false, reason: tr(en ? 'en' : 'zh', 'patch.insertLineOutOf') };
      }
      const insertPos = hunk.oldStart === 0 ? 0 : rawLines[hunk.oldStart - 1].to;
      if (hunk.newNoNewline && insertPos !== docText.length)
        return { hunk, ok: false, reason: tr(lang, 'patch.contextNotFoundIn') };
      if (usedRanges.some((r) => (r.from === r.to ? r.from === insertPos : insertPos > r.from && insertPos < r.to))) {
        return { hunk, ok: false, reason: tr(en ? 'en' : 'zh', 'patch.overlappingHunk') };
      }
      const needLeadEol = hunk.oldStart > 0 && !rawLines[hunk.oldStart - 1].hasNl;
      const body = hunk.newLines.join(eol);
      const trailEol = hunk.newLines.length > 0 && !hunk.newNoNewline ? eol : '';
      const replacement = (needLeadEol ? eol : '') + body + trailEol;
      usedRanges.push({ from: insertPos, to: insertPos });
      return {
        hunk, ok: true,
        patch: { from: insertPos, to: insertPos, oldText: '', replacement, note: hunk.header },
      };
    }

    const matches: number[] = [];
    for (let i = 0; i <= rawLines.length - oldBlock.length; i++) {
      let ok = true;
      for (let j = 0; j < oldBlock.length; j++) {
        if (rawLines[i + j].text !== oldBlock[j]) { ok = false; break; }
      }
      if (ok) {
        matches.push(i);
        if (matches.length > 1) break;
      }
    }
    if (!matches.length) {
      return { hunk, ok: false, reason: tr(en ? 'en' : 'zh', 'patch.contextNotFoundIn') };
    }
    const chosen = matches[0];
    if (matches.length > 1) {
      return { hunk, ok: false, reason: tr(lang, 'patch.ambiguousContextMatch') };
    }
    const from = rawLines[chosen].from;
    const lastLine = rawLines[chosen + oldBlock.length - 1];
    const to = lastLine.to;
    if (hunk.oldNoNewline === lastLine.hasNl || (hunk.newNoNewline && to !== docText.length)) {
      return { hunk, ok: false, reason: tr(lang, 'patch.contextNotFoundIn') };
    }
    if (usedRanges.some((r) => (r.from === r.to ? r.from >= from && r.from <= to : from < r.to && to > r.from))) {
      return { hunk, ok: false, reason: tr(en ? 'en' : 'zh', 'patch.overlappingHunk') };
    }
    usedRanges.push({ from, to });
    const oldText = docText.slice(from, to);
    let replacement = '';
    if (hunk.newLines.length > 0) {
      const wantTrailingNl = hunk.newNoNewline ? false : (hunk.oldNoNewline ? true : lastLine.hasNl);
      replacement = hunk.newLines.join(eol) + (wantTrailingNl ? eol : '');
    }
    return {
      hunk, ok: true,
      patch: { from, to, oldText, replacement, note: hunk.header },
    };
  });
}

export function openPatchImportModal(opts: {
  lang: Lang;
  activeFileRelOrName?: string;
  getDocVersion: () => number;
  getDocText: () => string;
  onPickPatchFile: () => Promise<string | null>;
  onRoutePatches: (patches: VerifiedAgentPatch[], expectedVersion: number) => Promise<boolean>;
}): void {
  const en = opts.lang === 'en';
  let matched: MatchedPatchHunk[] = [];
  let previewVersion = -1;
  const { body, footer, close } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'patch.importUnifiedDiffTo'),
    width: 600,
    bodyHtml: `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <span style="font-size:12.2px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'patch.pasteUnifiedDiffOr')}</span>
        <button type="button" class="btn-subtle" id="pi-load-file">${tr(en ? 'en' : 'zh', 'patch.openPatch')}</button>
      </div>
      <textarea id="pi-input" style="width:100%;height:150px;font-family:var(--font-mono);font-size:12px;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-canvas);color:var(--ink-primary);resize:vertical;outline:none" placeholder="@@ -10,4 +10,5 @@"></textarea>
      <div id="pi-preview" class="ext-diff-list" style="margin-top:10px"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="pi-apply" disabled>${tr(en ? 'en' : 'zh', 'patch.sendToReview')}</button>
    `,
  });

  const inp = body.querySelector<HTMLTextAreaElement>('#pi-input')!;
  const preview = body.querySelector<HTMLElement>('#pi-preview')!;
  const applyBtn = footer.querySelector<HTMLButtonElement>('#pi-apply')!;

  const refresh = () => {
    const hunks = parseUnifiedDiff(inp.value);
    previewVersion = opts.getDocVersion();
    matched = matchUnifiedHunksToDoc(opts.getDocText(), hunks, opts.lang, opts.activeFileRelOrName);
    const validCount = matched.filter((m) => m.ok).length;
    applyBtn.disabled = validCount === 0 || validCount !== matched.length;
    if (!hunks.length) {
      preview.innerHTML = inp.value.trim()
        ? `<div style="color:var(--ink-muted);font-size:12px">${tr(en ? 'en' : 'zh', 'patch.noValidUnifiedDiff')}</div>`
        : '';
      return;
    }
    preview.innerHTML = matched.map((m, idx) => `
      <div class="ext-diff-item">
        <div class="ext-diff-file">#${idx + 1} · ${m.hunk.filePath ? `${escHtml(m.hunk.filePath)} · ` : ''}${escHtml(m.hunk.header)} · <span style="color:${m.ok ? 'var(--accent-cool)' : 'var(--accent-danger)'}">${m.ok ? (tr(en ? 'en' : 'zh', 'patch.matched')) : escHtml(m.reason || '')}</span></div>
        <div style="color:var(--ink-muted);white-space:pre-wrap;max-height:72px;overflow:hidden">${escHtml(m.hunk.newLines.slice(0, 4).join('\n'))}</div>
      </div>
    `).join('');
  };

  inp.addEventListener('input', refresh);
  body.querySelector('#pi-load-file')!.addEventListener('click', async () => {
    const txt = await opts.onPickPatchFile();
    if (txt != null) { inp.value = txt; refresh(); }
  });
  applyBtn.addEventListener('click', async () => {
    const patches = matched.filter((m) => m.ok && m.patch).map((m) => m.patch!);
    if (!patches.length || patches.length !== matched.length || applyBtn.disabled) return;
    applyBtn.disabled = true;
    const ok = await opts.onRoutePatches(patches, previewVersion);
    if (ok) close();
    else { refresh(); }
  });
  inp.focus();
}
