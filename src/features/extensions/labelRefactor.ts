import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, tr } from '../../ui/i18n';

export interface LabelRefOccurrence {
  filePath: string;
  relPath: string;
  line: number;
  from: number;
  to: number;
  cmd: string;
  lineText: string;
}

export interface LabelScanResult {
  hits: LabelRefOccurrence[];
  fileCount: number;
  truncatedFiles?: number;
  fileHashes: Map<string, string>;
  activeDocVersion: number;
}

const PROTECTED_ENVS = new Set([
  'verbatim', 'verbatim*',
  'Verbatim', 'Verbatim*',
  'BVerbatim', 'BVerbatim*',
  'LVerbatim', 'LVerbatim*',
  'lstlisting',
  'minted',
  'comment',
]);

// Groups:
// 1,2,3: \label[*][opt]{key}
// 4,5,6: single/multi-key ref command[*][opt]{key1, key2, ...}
// 7,8,9,10: two-arg range ref command[*][opt]{key1}{key2}
// 11,12: \hyperref[key]
const REF_CMD_RE = /\\(label)(\*?)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}|\\(ref|eqref|pageref|autoref|nameref|cref|Cref|cpageref|Cpageref|vref|Vref|vpageref|labelcref|labelcpageref|namecref|nameCref|lcnamecref|subref|fullref)(\*?)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}|\\(crefrange|Crefrange|cpagerefrange|Cpagerefrange|vrefrange|vpagerefrange)(\*?)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}\s*\{([^}]+)\}|\\(hyperref)\s*\[([^\]]+)\]/g;

export function isValidLabelKey(key: string): boolean {
  return Boolean(key && !/[\s{},%\\\[\]]/.test(key));
}

function appendMaskedSpan(out: string[], text: string, start: number, end: number): void {
  let segStart = start;
  for (let k = start; k < end; k++) {
    const cc = text.charCodeAt(k);
    if (cc === 10 || cc === 13) {
      if (k > segStart) out.push(' '.repeat(k - segStart));
      out.push(text[k]);
      segStart = k + 1;
    }
  }
  if (end > segStart) out.push(' '.repeat(end - segStart));
}

function findSameLineDelimEnd(text: string, start: number, delim: string): number {
  const n = text.length;
  for (let k = start; k < n; k++) {
    const ch = text[k];
    if (ch === '\n' || ch === '\r') return k;
    if (ch === delim) return k + 1;
  }
  return n;
}

function findSameLineBraceEnd(text: string, openBraceIdx: number): number {
  const n = text.length;
  let depth = 1;
  let k = openBraceIdx + 1;
  while (k < n && depth > 0) {
    const ch = text[k];
    if (ch === '\n' || ch === '\r') return k;
    if (ch === '\\') { k += 2; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    k++;
  }
  return Math.min(k, n);
}

function skipSameLineBracketOpt(text: string, idx: number): number {
  const n = text.length;
  let k = idx;
  while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
  if (k >= n || text[k] !== '[') return idx;
  let depth = 1;
  k++;
  while (k < n && depth > 0) {
    const ch = text[k];
    if (ch === '\n' || ch === '\r') return idx;
    if (ch === '\\') { k += 2; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    k++;
  }
  return depth === 0 ? k : idx;
}

/**
 * Produces a same-length masked string where verbatim/lstlisting/minted/comment
 * environments, inline verbatim (\verb, \lstinline, \mintinline), % comments,
 * and escaped pairs (\\, \%) are replaced with spaces while preserving \r and \n.
 * Exact UTF-16 offsets and line numbers remain invariant.
 */
function maskProtectedLatex(text: string): string {
  const n = text.length;
  const out: string[] = [];
  let plainStart = 0;
  let i = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) out.push(text.slice(plainStart, end));
  };

  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      if (i + 1 < n) {
        const next = text.charCodeAt(i + 1);
        if (next === 92 /* \\ */ || next === 37 /* \% */) {
          flushPlain(i);
          out.push('  ');
          i += 2;
          plainStart = i;
          continue;
        }
      }

      // Check \begin{verbatim|lstlisting|minted|comment|...}
      if (text.startsWith('\\begin{', i)) {
        const closeBrace = text.indexOf('}', i + 7);
        if (closeBrace > i + 7 && closeBrace - (i + 7) <= 24) {
          const envName = text.slice(i + 7, closeBrace);
          if (PROTECTED_ENVS.has(envName)) {
            const endTag = `\\end{${envName}}`;
            const endIdx = text.indexOf(endTag, closeBrace + 1);
            const stop = endIdx >= 0 ? endIdx + endTag.length : n;
            flushPlain(i);
            appendMaskedSpan(out, text, i, stop);
            i = stop;
            plainStart = i;
            continue;
          }
        }
      }

      // Check \verb / \verb*
      if (text.startsWith('\\verb', i)) {
        let p = i + 5;
        if (p < n && text[p] === '*') p++;
        if (p < n) {
          const d = text[p];
          if (d !== '\n' && d !== '\r' && !/[A-Za-z]/.test(d)) {
            const stop = findSameLineDelimEnd(text, p + 1, d);
            flushPlain(i);
            appendMaskedSpan(out, text, i, stop);
            i = stop;
            plainStart = i;
            continue;
          }
        }
      }

      // Check \lstinline[opt]{...} or \lstinline[opt]<delim>...<delim>
      if (text.startsWith('\\lstinline', i) && (i + 10 >= n || !/[A-Za-z@]/.test(text[i + 10]))) {
        let p = skipSameLineBracketOpt(text, i + 10);
        while (p < n && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < n && text[p] !== '\n' && text[p] !== '\r') {
          const d = text[p];
          const stop = d === '{'
            ? findSameLineBraceEnd(text, p)
            : (!/[A-Za-z]/.test(d) ? findSameLineDelimEnd(text, p + 1, d) : -1);
          if (stop > i) {
            flushPlain(i);
            appendMaskedSpan(out, text, i, stop);
            i = stop;
            plainStart = i;
            continue;
          }
        }
      }

      // Check \mintinline[opt]{lang}{...} or \mintinline[opt]{lang}<delim>...<delim>
      if (text.startsWith('\\mintinline', i) && (i + 11 >= n || !/[A-Za-z@]/.test(text[i + 11]))) {
        let p = skipSameLineBracketOpt(text, i + 11);
        while (p < n && (text[p] === ' ' || text[p] === '\t')) p++;
        if (p < n && text[p] === '{') {
          p = findSameLineBraceEnd(text, p);
          while (p < n && (text[p] === ' ' || text[p] === '\t')) p++;
          if (p < n && text[p] !== '\n' && text[p] !== '\r') {
            const d = text[p];
            const stop = d === '{'
              ? findSameLineBraceEnd(text, p)
              : (!/[A-Za-z]/.test(d) ? findSameLineDelimEnd(text, p + 1, d) : -1);
            if (stop > i) {
              flushPlain(i);
              appendMaskedSpan(out, text, i, stop);
              i = stop;
              plainStart = i;
              continue;
            }
          }
        }
      }

      i++;
      continue;
    }

    if (ch === 37 /* % */) {
      let end = i + 1;
      while (end < n && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++;
      flushPlain(i);
      out.push(' '.repeat(end - i));
      i = end;
      plainStart = i;
      continue;
    }

    i++;
  }

  flushPlain(n);
  return out.join('');
}

interface KeySpan {
  cmd: string;
  key: string;
  from: number;
  to: number;
}

function collectKeySpans(masked: string): KeySpan[] {
  const spans: KeySpan[] = [];
  REF_CMD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_CMD_RE.exec(masked)) !== null) {
    if (m[1]) {
      // \label[*][opt]{key}
      const cmd = m[1] + (m[2] || '');
      const body = m[3];
      const bodyStart = m.index + m[0].length - 1 - body.length;
      const leadWs = body.length - body.trimStart().length;
      const trimmed = body.trim();
      if (trimmed) {
        const from = bodyStart + leadWs;
        spans.push({ cmd, key: trimmed, from, to: from + trimmed.length });
      }
    } else if (m[4]) {
      // multi-key ref command[*][opt]{k1, k2, ...}
      const cmd = m[4] + (m[5] || '');
      const body = m[6];
      const bodyStart = m.index + m[0].length - 1 - body.length;
      let cur = 0;
      for (const seg of body.split(',')) {
        const leadWs = seg.length - seg.trimStart().length;
        const trimmed = seg.trim();
        if (trimmed) {
          const from = bodyStart + cur + leadWs;
          spans.push({ cmd, key: trimmed, from, to: from + trimmed.length });
        }
        cur += seg.length + 1;
      }
    } else if (m[7]) {
      // two-arg range command[*][opt]{k1}{k2}
      const cmd = m[7] + (m[8] || '');
      const arg1 = m[9];
      const arg2 = m[10];
      const arg2Start = m.index + m[0].length - 1 - arg2.length;
      let close1 = arg2Start - 2;
      while (close1 > m.index && /\s/.test(masked[close1])) close1--;
      const arg1Start = close1 - arg1.length;

      for (const [arg, argStart] of [[arg1, arg1Start], [arg2, arg2Start]] as const) {
        const leadWs = arg.length - arg.trimStart().length;
        const trimmed = arg.trim();
        if (trimmed) {
          const from = argStart + leadWs;
          spans.push({ cmd, key: trimmed, from, to: from + trimmed.length });
        }
      }
    } else if (m[11]) {
      // \hyperref[key]
      const cmd = m[11];
      const body = m[12];
      const bodyStart = m.index + m[0].length - 1 - body.length;
      const leadWs = body.length - body.trimStart().length;
      const trimmed = body.trim();
      if (trimmed) {
        const from = bodyStart + leadWs;
        spans.push({ cmd, key: trimmed, from, to: from + trimmed.length });
      }
    }
  }
  return spans;
}

function buildLineStarts(text: string): number[] {
  const starts: number[] = [0];
  let idx = text.indexOf('\n');
  while (idx !== -1) {
    starts.push(idx + 1);
    idx = text.indexOf('\n', idx + 1);
  }
  return starts;
}

function offsetToLineIndex(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function extractLabelAtCursor(lineText: string, col: number): string {
  const masked = maskProtectedLatex(lineText);
  REF_CMD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_CMD_RE.exec(masked)) !== null) {
    const cmdStart = m.index;
    const cmdEnd = m.index + m[0].length;
    if (col < cmdStart || col > cmdEnd) continue;

    if (m[1]) return m[3].trim();
    if (m[11]) return m[12].trim();
    if (m[7]) {
      const arg1 = m[9];
      const arg2 = m[10];
      const arg2Start = cmdEnd - 1 - arg2.length;
      return col >= arg2Start - 1 ? arg2.trim() : arg1.trim();
    }
    if (m[4]) {
      const body = m[6];
      const bodyStart = cmdEnd - 1 - body.length;
      let cur = 0;
      for (const seg of body.split(',')) {
        const segStart = bodyStart + cur;
        const segEnd = segStart + seg.length;
        if (col <= segEnd || cur + seg.length >= body.length) return seg.trim();
        cur += seg.length + 1;
      }
    }
  }
  return '';
}

export function findLabelOccurrencesInText(
  text: string,
  targetKey: string,
  filePath: string,
  relPath: string,
): LabelRefOccurrence[] {
  if (!targetKey) return [];
  const masked = maskProtectedLatex(text);
  const spans = collectKeySpans(masked);
  if (!spans.length) return [];

  const lineStarts = buildLineStarts(text);
  const hits: LabelRefOccurrence[] = [];
  for (const s of spans) {
    if (s.key !== targetKey) continue;
    const lineIdx = offsetToLineIndex(lineStarts, s.from);
    const lStart = lineStarts[lineIdx];
    const lEnd = lineIdx + 1 < lineStarts.length ? lineStarts[lineIdx + 1] - 1 : text.length;
    const lineText = text.slice(lStart, lEnd).replace(/\r$/, '').trim();
    hits.push({
      filePath,
      relPath,
      line: lineIdx + 1,
      from: s.from,
      to: s.to,
      cmd: s.cmd,
      lineText,
    });
  }
  return hits;
}

export function applyOccurrencesToText(text: string, hits: LabelRefOccurrence[], newKey: string, expectedOldKey?: string): string | null {
  const sorted = hits.slice().sort((a, b) => b.from - a.from);
  let out = text;
  let prevFrom = Number.POSITIVE_INFINITY;
  for (const h of sorted) {
    if (h.from < 0 || h.to > out.length || h.from > h.to) return null;
    if (h.to > prevFrom) return null;
    if (expectedOldKey !== undefined && out.slice(h.from, h.to) !== expectedOldKey) return null;
    out = out.slice(0, h.from) + newKey + out.slice(h.to);
    prevFrom = h.from;
  }
  return out;
}

export function openLabelRefactorModal(opts: {
  lang: Lang;
  initialKey: string;
  scanProject: (oldKey: string) => Promise<LabelScanResult>;
  applyRename: (oldKey: string, newKey: string, scan: LabelScanResult) => Promise<{ ok: boolean; updatedFiles: number; error?: string }>;
}): void {
  const en = opts.lang === 'en';
  let currentScan: LabelScanResult | null = null;
  let scannedKey = '';
  const { body, footer, close } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'labelRef.renameLabelAcrossProject'),
    width: 560,
    bodyHtml: `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-secondary)">
          <span>${tr(en ? 'en' : 'zh', 'labelRef.currentLabel')}</span>
          <input id="lr-old" class="settings-num" style="width:100%;text-align:left" value="${escHtml(opts.initialKey)}" autocomplete="off" spellcheck="false" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-secondary)">
          <span>${tr(en ? 'en' : 'zh', 'labelRef.newLabel')}</span>
          <input id="lr-new" class="settings-num" style="width:100%;text-align:left" value="${escHtml(opts.initialKey)}" autocomplete="off" spellcheck="false" />
        </label>
      </div>
      <div id="lr-summary" style="font-size:12px;color:var(--ink-muted);margin-bottom:8px"></div>
      <div id="lr-list" class="ext-diff-list"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="lr-apply" disabled>${tr(en ? 'en' : 'zh', 'labelRef.applyRename')}</button>
    `,
  });

  const oldInp = body.querySelector<HTMLInputElement>('#lr-old')!;
  const newInp = body.querySelector<HTMLInputElement>('#lr-new')!;
  const sumEl = body.querySelector<HTMLElement>('#lr-summary')!;
  const listEl = body.querySelector<HTMLElement>('#lr-list')!;
  const applyBtn = footer.querySelector<HTMLButtonElement>('#lr-apply')!;

  const syncBtn = () => {
    const o = oldInp.value.trim(), n = newInp.value.trim();
    applyBtn.disabled = !(currentScan && currentScan.hits.length > 0 && o === scannedKey && o && isValidLabelKey(n) && o !== n);
  };

  let scanSeq = 0;
  let scanTimer: number | null = null;
  const runScan = async () => {
    const seq = ++scanSeq;
    const oldKey = oldInp.value.trim();
    currentScan = null;
    scannedKey = '';
    syncBtn();
    if (!oldKey) { sumEl.textContent = ''; listEl.innerHTML = ''; return; }
    sumEl.textContent = tr(en ? 'en' : 'zh', 'labelRef.scanningProject');
    const res = await opts.scanProject(oldKey);
    if (seq !== scanSeq) return;
    currentScan = res;
    scannedKey = oldKey;
    const truncNote = res.truncatedFiles
      ? (tr(en ? 'en' : 'zh', 'labelRef.extraTexFilesSkipped', { truncatedFiles: res.truncatedFiles }))
      : '';
    sumEl.textContent = (tr(en ? 'en' : 'zh', 'labelRef.foundReferenceSAcross', { fileCount: res.fileCount, count: res.hits.length })) + truncNote;
    listEl.innerHTML = res.hits.slice(0, 80).map((h) => `
      <div class="ext-diff-item">
        <div class="ext-diff-file">${escHtml(h.relPath)} · L${h.line} (\\${escHtml(h.cmd)})</div>
        <div style="color:var(--ink-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(h.lineText)}</div>
      </div>
    `).join('');
    syncBtn();
  };

  oldInp.addEventListener('input', () => {
    currentScan = null; scannedKey = ''; syncBtn();
    if (scanTimer) window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => { scanTimer = null; void runScan(); }, 220);
  });
  oldInp.addEventListener('change', () => {
    if (scanTimer) { window.clearTimeout(scanTimer); scanTimer = null; }
    void runScan();
  });
  newInp.addEventListener('input', syncBtn);
  applyBtn.addEventListener('click', async () => {
    const oldKey = oldInp.value.trim(), newKey = newInp.value.trim();
    if (!currentScan || oldKey !== scannedKey || !oldKey || !isValidLabelKey(newKey) || oldKey === newKey || !currentScan.hits.length) return;
    applyBtn.disabled = true;
    const res = await opts.applyRename(oldKey, newKey, currentScan);
    if (res.ok) close();
    else { sumEl.textContent = res.error || (tr(en ? 'en' : 'zh', 'labelRef.renameFailed')); applyBtn.disabled = false; }
  });

  if (opts.initialKey) void runScan();
  newInp.focus(); newInp.select();
}
