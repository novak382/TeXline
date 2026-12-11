import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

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

const REF_CMD_RE = /\\(label|ref|eqref|pageref|autoref|cref|Cref|vref|Vref|nameref)\s*(?:\[[^\]]*\])?\{([^}]+)\}|\\(hyperref)\s*\[([^\]]+)\]/g;

function stripCommentOffset(line: string): number {
  const pct = line.indexOf('%');
  if (pct === -1) return line.length;
  for (let i = pct; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) return i;
    }
  }
  return line.length;
}

export function extractLabelAtCursor(lineText: string, col: number): string {
  const codeEnd = stripCommentOffset(lineText);
  const code = lineText.slice(0, codeEnd);
  REF_CMD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_CMD_RE.exec(code)) !== null) {
    const isHyper = Boolean(m[3]);
    const body = isHyper ? m[4] : m[2];
    const openChar = isHyper ? '[' : '{';
    const bodyStart = m.index + m[0].lastIndexOf(openChar) + 1;
    if (col >= m.index && col <= m.index + m[0].length) {
      if (isHyper) return body.trim();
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
  const hits: LabelRefOccurrence[] = [];
  const lines = text.split('\n');
  let offset = 0, inVerb = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const codeEnd = stripCommentOffset(line);
    const code = line.slice(0, codeEnd);
    if (!inVerb && /\\begin\{(verbatim|Verbatim|lstlisting|minted|comment)\}/.test(code)) {
      inVerb = true;
    } else if (inVerb) {
      if (/\\end\{(verbatim|Verbatim|lstlisting|minted|comment)\}/.test(line)) inVerb = false;
    } else if (code.includes('\\')) {
      REF_CMD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = REF_CMD_RE.exec(code)) !== null) {
        const isHyper = Boolean(m[3]);
        const cmd = isHyper ? m[3] : m[1];
        const body = isHyper ? m[4] : m[2];
        const openChar = isHyper ? '[' : '{';
        const bodyStart = m.index + m[0].lastIndexOf(openChar) + 1;
        const segments = isHyper ? [body] : body.split(',');
        let cur = 0;
        for (const seg of segments) {
          const leadWs = seg.length - seg.trimStart().length;
          const trimmed = seg.trim();
          if (trimmed === targetKey) {
            const from = offset + bodyStart + cur + leadWs;
            hits.push({ filePath, relPath, line: i + 1, from, to: from + trimmed.length, cmd, lineText: line.trim() });
          }
          cur += seg.length + 1;
        }
      }
    }
    if (inVerb && /\\end\{(verbatim|Verbatim|lstlisting|minted|comment)\}/.test(code)) inVerb = false;
    offset += line.length + 1;
  }
  return hits;
}

export function applyOccurrencesToText(text: string, hits: LabelRefOccurrence[], newKey: string, expectedOldKey?: string): string | null {
  const sorted = hits.slice().sort((a, b) => b.from - a.from);
  let out = text;
  for (const h of sorted) {
    if (h.from < 0 || h.to > out.length || h.from > h.to) return null;
    if (expectedOldKey !== undefined && out.slice(h.from, h.to) !== expectedOldKey) return null;
    out = out.slice(0, h.from) + newKey + out.slice(h.to);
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
    title: en ? 'Rename Label Across Project' : '跨文件重命名标签',
    width: 560,
    bodyHtml: `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-secondary)">
          <span>${en ? 'Current label' : '原标签名'}</span>
          <input id="lr-old" class="settings-num" style="width:100%;text-align:left" value="${escHtml(opts.initialKey)}" autocomplete="off" spellcheck="false" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-secondary)">
          <span>${en ? 'New label' : '新标签名'}</span>
          <input id="lr-new" class="settings-num" style="width:100%;text-align:left" value="${escHtml(opts.initialKey)}" autocomplete="off" spellcheck="false" />
        </label>
      </div>
      <div id="lr-summary" style="font-size:12px;color:var(--ink-muted);margin-bottom:8px"></div>
      <div id="lr-list" class="ext-diff-list"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="lr-apply" disabled>${en ? 'Apply Rename' : '应用重命名'}</button>
    `,
  });

  const oldInp = body.querySelector<HTMLInputElement>('#lr-old')!;
  const newInp = body.querySelector<HTMLInputElement>('#lr-new')!;
  const sumEl = body.querySelector<HTMLElement>('#lr-summary')!;
  const listEl = body.querySelector<HTMLElement>('#lr-list')!;
  const applyBtn = footer.querySelector<HTMLButtonElement>('#lr-apply')!;

  const validateNewKey = (k: string) => Boolean(k && !/[\s{},%\\\[\]]/.test(k));
  const syncBtn = () => {
    const o = oldInp.value.trim(), n = newInp.value.trim();
    applyBtn.disabled = !(currentScan && currentScan.hits.length > 0 && o === scannedKey && o && validateNewKey(n) && o !== n);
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
    sumEl.textContent = en ? 'Scanning project…' : '正在扫描项目…';
    const res = await opts.scanProject(oldKey);
    if (seq !== scanSeq) return;
    currentScan = res;
    scannedKey = oldKey;
    const truncNote = res.truncatedFiles
      ? (en ? ` (${res.truncatedFiles} extra .tex files skipped)` : `（已略过超出上限的 ${res.truncatedFiles} 个 .tex 文件）`)
      : '';
    sumEl.textContent = (en
      ? `Found ${res.hits.length} reference(s) across ${res.fileCount} file(s)`
      : `在 ${res.fileCount} 个文件中找到 ${res.hits.length} 处匹配`) + truncNote;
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
    if (!currentScan || oldKey !== scannedKey || !oldKey || !validateNewKey(newKey) || oldKey === newKey || !currentScan.hits.length) return;
    applyBtn.disabled = true;
    const res = await opts.applyRename(oldKey, newKey, currentScan);
    if (res.ok) close();
    else { sumEl.textContent = res.error || (en ? 'Rename failed' : '重命名失败'); applyBtn.disabled = false; }
  });

  if (opts.initialKey) void runScan();
  newInp.focus(); newInp.select();
}
