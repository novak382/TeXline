import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { canEditTable, parseTableSource, patchTableSource, tableText, type TableChange, type TablePatch, type TableSource } from './tableSource';
import { openExistingTable } from './tableExisting';
export { applyTablePatch, tableIsActive } from './tableExisting';

export type BasicColumnAlign = 'l' | 'c' | 'r';
export type ColumnAlign = BasicColumnAlign | 'S';
export type DelimitedFormat = 'html' | 'tsv' | 'csv' | 'semicolon';

export interface ParsedDelimitedTable {
  rows: string[][];
  hasHeader: boolean;
  delimiter: DelimitedFormat;
  aligns: BasicColumnAlign[];
  suggestedAligns: ColumnAlign[];
  numericColumns: boolean[];
}

export interface BooktabsFormatOptions {
  [owner]?: TableSource;
  rows: string[][];
  aligns?: ColumnAlign[];
  hasHeader?: boolean;
  booktabs?: boolean;
  siunitx?: boolean;
  wrapTableEnv?: boolean;
  caption?: string;
  label?: string;
  escapeCells?: boolean;
  alignColumns?: boolean;
}

const MISSING_CELL_RE = /^(?:-|–|—|--|---|n\/?a|nan|null|\.{2,3}|…|\\text\{--\})$/i;
const HEADER_HINT_RE = /^(?:method|model|metric|dataset|task|system|approach|algorithm|baseline|variant|name|item|parameter|param|feature|variable|factor|year|group|category|type|class|benchmark|setting|config|stage|phase|step|index|id|方法|模型|指标|数据集|任务|系统|算法|基线|名称|项目|参数|特征|变量|年份|分组|类别|类型|配置|阶段|步骤)$/i;
const YEAR_HEADER_RE = /^(?:19|20)\d{2}$/;

const LATEX_SPECIAL_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

function escapeLatexPlainSegment(seg: string): string {
  return seg
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[\\&%$#_{}~^]/g, (ch) => LATEX_SPECIAL_MAP[ch] || ch);
}

export function escapeLatexCell(raw: string): string {
  if (!raw) return '';
  let out = '';
  let plainStart = 0;
  let i = 0;

  while (i < raw.length) {
    if (raw[i] === '$') {
      let close = -1;
      for (let j = i + 1; j < raw.length; j++) {
        if (raw[j] === '\\' && j + 1 < raw.length) {
          j++;
          continue;
        }
        if (raw[j] === '\n' || raw[j] === '\r') break;
        if (raw[j] === '$') {
          close = j;
          break;
        }
      }
      if (close > i + 1) {
        const inner = raw.slice(i + 1, close);
        const nextChar = raw[close + 1] || '';
        const hasEdgeSpace = /^\s/.test(inner) || /\s$/.test(inner);
        const looksLikeCurrencyPair = /^\d/.test(inner) && /^\d/.test(nextChar);
        if (!hasEdgeSpace && !looksLikeCurrencyPair) {
          if (i > plainStart) out += escapeLatexPlainSegment(raw.slice(plainStart, i));
          out += raw.slice(i, close + 1);
          i = close + 1;
          plainStart = i;
          continue;
        }
      }
    }
    i++;
  }

  if (plainStart < raw.length) out += escapeLatexPlainSegment(raw.slice(plainStart));
  return out;
}

function normalizeCellText(raw: string): string {
  return raw
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function isMissingPlaceholder(raw: string): boolean {
  const s = raw.trim();
  return !s || MISSING_CELL_RE.test(s);
}

export function isNumericCell(raw: string): boolean {
  let s = raw.trim();
  if (!s) return false;
  if (s.startsWith('$') && s.endsWith('$') && s.length > 2) s = s.slice(1, -1).trim();
  const boldMatch = /^\\(?:textbf|mathbf|bm)\{(.+)\}$/.exec(s);
  if (boldMatch) s = boldMatch[1].trim();
  s = s.replace(/\u2212/g, '-').replace(/\\pm\b/g, '±').replace(/\\times\b/g, 'x').trim();
  if (!/\d/.test(s)) return false;

  // Strip optional leading comparator or currency symbol
  let core = s.replace(/^(?:<=|>=|<|>|\\le\b|\\ge\b|\\approx\b|~)?\s*/, '');
  core = core.replace(/^[$€£¥₩₹]\s*/, '');
  // Strip optional trailing significance markers / percent
  core = core.replace(/\s*(?:%|\\%|[*†‡§]+)+$/, '').trim();
  // Parenthesized negative/std: (12.34)
  if (core.startsWith('(') && core.endsWith(')') && core.length > 2) {
    core = core.slice(1, -1).trim();
  }
  if (!core) return false;

  const numAtom = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)?(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
  // Plain number or scientific notation (e.g. 1.2e-3 or 1.2 x 10^{-3})
  if (new RegExp(`^${numAtom}$`).test(core) && /\d/.test(core)) return true;
  if (new RegExp(`^${numAtom}\\s*x\\s*10\\^\\{?[+-]?\\d+\\}?$`, 'i').test(core)) return true;
  // Value with uncertainty: 95.4 ± 0.2, 95.4 +/- 0.2, 95.4(2)
  if (new RegExp(`^${numAtom}\\s*(?:±|\\+/-)\\s*${numAtom}$`).test(core)) return true;
  if (new RegExp(`^${numAtom}\\s*\\(\\d+(?:\\.\\d+)?\\)$`).test(core)) return true;
  return false;
}

export function isSiunitxCompatibleCell(raw: string): boolean {
  const s = raw.trim().replace(/\u2212/g, '-');
  if (!s || isMissingPlaceholder(s)) return true;
  if (/[$€£¥₩₹%<>~*†‡§\\]/.test(s)) return false;
  const atom = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
  return (
    new RegExp(`^${atom}$`).test(s) ||
    new RegExp(`^${atom}\\s*(?:±|\\+/-)\\s*${atom}$`).test(s) ||
    new RegExp(`^${atom}\\(\\d+\\)$`).test(s)
  );
}

export function detectHeaderRow(rows: string[][], htmlHasHeader?: boolean): boolean {
  if (!rows.length) return false;
  if (htmlHasHeader) return true;
  if (rows.length < 2) return false;

  const row0 = rows[0];
  const body = rows.slice(1);
  let r0NonEmpty = 0;
  let r0Numeric = 0;
  let r0Years = 0;
  let r0NonYearNumeric = 0;
  for (const cell of row0) {
    const t = cell.trim();
    if (!t) continue;
    r0NonEmpty++;
    if (isNumericCell(t)) {
      r0Numeric++;
      if (YEAR_HEADER_RE.test(t)) r0Years++;
      else r0NonYearNumeric++;
    }
  }
  if (r0NonEmpty === 0) return false;

  let bodyNonEmpty = 0;
  let bodyNumeric = 0;
  let bodyHasDecimal = false;
  for (const r of body) {
    for (const cell of r) {
      const t = cell.trim();
      if (!t || isMissingPlaceholder(t)) continue;
      bodyNonEmpty++;
      if (isNumericCell(t)) {
        bodyNumeric++;
        if (/[.%]/.test(t)) bodyHasDecimal = true;
      }
    }
  }

  // Row 0 has no numeric cells while body contains numbers -> clear header
  if (r0Numeric === 0 && bodyNumeric > 0) return true;

  // Row 0 has year headers (e.g. Model | 2023 | 2024) above decimal/percentage metrics
  if (r0Years > 0 && r0NonYearNumeric === 0 && (bodyHasDecimal || HEADER_HINT_RE.test(row0[0]?.trim() || ''))) {
    return true;
  }

  // Purely text table: treat row 0 as header if concise labels without trailing sentence punctuation
  if (r0Numeric === 0 && bodyNumeric === 0) {
    const allConcise = row0.every((c) => {
      const t = c.trim();
      return t.length <= 42 && !/[.。!?]$/.test(t);
    });
    return allConcise && r0NonEmpty >= Math.ceil(row0.length * 0.5);
  }

  // Row 0 has a header keyword in col 0 and significantly fewer numbers than body
  if (HEADER_HINT_RE.test(row0[0]?.trim() || '') && r0Numeric / r0NonEmpty < 0.5) return true;

  return false;
}

export function inferColumnAlignments(
  rows: string[][],
  opts: { hasHeader?: boolean; siunitx?: boolean } = {},
): ColumnAlign[] {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (maxCols === 0) return [];
  const hasHeader = opts.hasHeader ?? detectHeaderRow(rows);
  const dataRows = hasHeader && rows.length > 1 ? rows.slice(1) : rows;
  const aligns: ColumnAlign[] = [];

  for (let c = 0; c < maxCols; c++) {
    let nonPlaceholder = 0;
    let numericCount = 0;
    let siunitxOk = 0;
    let maxTextLen = 0;

    for (const row of dataRows) {
      const val = (row[c] ?? '').trim();
      if (!val || isMissingPlaceholder(val)) continue;
      nonPlaceholder++;
      if (val.length > maxTextLen) maxTextLen = val.length;
      if (isNumericCell(val)) {
        numericCount++;
        if (isSiunitxCompatibleCell(val)) siunitxOk++;
      }
    }

    if (nonPlaceholder > 0 && numericCount / nonPlaceholder >= 0.6) {
      if (opts.siunitx && siunitxOk === numericCount) aligns.push('S');
      else aligns.push('r');
    } else if (c > 0 && nonPlaceholder > 0 && maxTextLen <= 4) {
      aligns.push('c');
    } else {
      aligns.push('l');
    }
  }
  return aligns;
}

function parseRfc4180(input: string, sep: string): string[][] {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      if (row.length >= 127) return [];
      row.push(normalizeCellText(cell));
      cell = '';
    } else if (ch === '\n') {
      if (rows.length >= 1000) return [];
      row.push(normalizeCellText(cell));
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) return [];
  if (cell.length > 0 || row.length > 0) {
    row.push(normalizeCellText(cell));
    rows.push(row);
  }

  // Strip leading and trailing completely empty rows
  while (rows.length && rows[0].every((c) => c === '')) rows.shift();
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

function safeFromCodePoint(cp: number, fallback: string): string {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF && (cp < 0xD800 || cp > 0xDFFF)
    ? String.fromCodePoint(cp)
    : fallback;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (full, hex) => safeFromCodePoint(parseInt(hex, 16), full))
    .replace(/&#(\d+);/g, (full, dec) => safeFromCodePoint(parseInt(dec, 10), full));
}

function parseHtmlTableFallback(htmlText: string): { rows: string[][]; hasHeader: boolean } | null {
  const tableMatch = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(htmlText);
  if (!tableMatch) return null;
  const body = tableMatch[1];
  const hasThead = /<thead\b/i.test(body);
  const rows: string[][] = [];
  let firstRowHasTh = false;

  for (const trMatch of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const trBody = trMatch[1];
    const row: string[] = [];
    let rowHasTh = false;
    for (const cellMatch of trBody.matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      if (cellMatch[1].toLowerCase() === 'th') rowHasTh = true;
      const attrs = cellMatch[2] || '';
      const spanM = /\bcolspan\s*=\s*["']?(\d+)/i.exec(attrs);
      const colspan = spanM ? Math.max(1, Math.min(20, parseInt(spanM[1], 10))) : 1;
      const text = normalizeCellText(
        decodeHtmlEntities(cellMatch[3].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')),
      );
      row.push(text);
      for (let k = 1; k < colspan; k++) row.push('');
    }
    if (row.length > 0) {
      if (rows.length === 0 && rowHasTh) firstRowHasTh = true;
      rows.push(row);
    }
  }
  return rows.length ? { rows, hasHeader: hasThead || firstRowHasTh } : null;
}

function parseHtmlTable(htmlText: string): { rows: string[][]; hasHeader: boolean } | null {
  if (!htmlText || !/<table[\s>]/i.test(htmlText)) return null;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return null;
    const hasThead = Boolean(table.querySelector('thead'));
    let firstRowHasTh = false;
    const rows: string[][] = [];
    for (const tr of Array.from(table.querySelectorAll('tr'))) {
      const cells = Array.from(tr.querySelectorAll(':scope > th, :scope > td'));
      if (!cells.length) continue;
      const row: string[] = [];
      let rowHasTh = false;
      for (const cell of cells) {
        if (cell.tagName === 'TH') rowHasTh = true;
        const colspan = Math.max(1, Math.min(20, parseInt(cell.getAttribute('colspan') || '1', 10) || 1));
        row.push(normalizeCellText(cell.textContent || ''));
        for (let k = 1; k < colspan; k++) row.push('');
      }
      if (rows.length === 0 && rowHasTh) firstRowHasTh = true;
      rows.push(row);
    }
    return rows.length ? { rows, hasHeader: hasThead || firstRowHasTh } : null;
  }
  return parseHtmlTableFallback(htmlText);
}

function padRaggedRows(rows: string[][]): string[][] {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return rows.map((r) => (r.length < maxCols ? [...r, ...Array(maxCols - r.length).fill('')] : r));
}

function finalizeParsedTable(
  rawRows: string[][],
  delimiter: DelimitedFormat,
  htmlHasHeader?: boolean,
): ParsedDelimitedTable | null {
  const width = rawRows.reduce((n, row) => Math.max(n, row.length), 0);
  if (width > 128 || rawRows.length > 1000 || width * rawRows.length > 10000) return null;
  const rows = padRaggedRows(rawRows);
  const hasHeader = detectHeaderRow(rows, htmlHasHeader);
  const basicAligns = inferColumnAlignments(rows, { hasHeader, siunitx: false }) as BasicColumnAlign[];
  const suggestedAligns = inferColumnAlignments(rows, { hasHeader, siunitx: true });
  const numericColumns = basicAligns.map((a) => a === 'r');
  return { rows, hasHeader, delimiter, aligns: basicAligns, suggestedAligns, numericColumns };
}

function isConsistentMultiRowDelimited(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (maxCols < 2) return false;
  const multiColRows = rows.filter((r) => r.length >= 2);
  if (multiColRows.length < 2) return false;
  if (rows.length === 2) return rows[0].length === rows[1].length && rows[0].length >= 2;

  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.length, (counts.get(r.length) || 0) + 1);
  let modalCols = 0;
  let modalFreq = 0;
  for (const [cols, freq] of counts) {
    if (cols >= 2 && freq > modalFreq) {
      modalCols = cols;
      modalFreq = freq;
    }
  }
  return modalCols >= 2 && multiColRows.length >= Math.ceil(rows.length * 0.6) && modalFreq >= Math.ceil(rows.length * 0.5);
}

export function parseDelimitedTable(plainText: string, htmlText = ''): ParsedDelimitedTable | null {
  if (plainText.length > 1048576 || htmlText.length > 4194304 || /\\(?:begin|end)\s*\{/.test(plainText)) return null;
  const tables = /<table\b/gi;
  if ((tables.test(htmlText) && tables.test(htmlText)) || /\browspan\s*=\s*["']?(?!1\b)\d+/i.test(htmlText)) return null;
  const htmlParsed = parseHtmlTable(htmlText);
  if (htmlParsed && (htmlParsed.rows.length >= 2 || (htmlParsed.rows.length === 1 && htmlParsed.rows[0].length >= 2))) {
    return finalizeParsedTable(htmlParsed.rows, 'html', htmlParsed.hasHeader);
  }

  const trimmed = plainText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;

  // 1. TSV (Excel / Google Sheets / pandas)
  if (trimmed.includes('\t')) {
    const tsvRows = parseRfc4180(plainText, '\t');
    if (!tsvRows.length) return null;
    const maxCols = tsvRows.reduce((m, r) => Math.max(m, r.length), 0);
    if (maxCols >= 2 && (tsvRows.length >= 2 || tsvRows[0].length >= 2)) {
      return finalizeParsedTable(tsvRows, 'tsv');
    }
  }

  // 2. CSV (comma-separated, requires >= 2 consistent rows to avoid hijacking single-cell prose)
  if (trimmed.includes(',')) {
    const csvRows = parseRfc4180(plainText, ',');
    if (isConsistentMultiRowDelimited(csvRows)) {
      return finalizeParsedTable(csvRows, 'csv');
    }
  }

  // 3. Semicolon-separated CSV (European Excel)
  if (trimmed.includes(';')) {
    const semiRows = parseRfc4180(plainText, ';');
    if (isConsistentMultiRowDelimited(semiRows)) {
      return finalizeParsedTable(semiRows, 'semicolon');
    }
  }

  return null;
}

export function parseSpreadsheetClipboard(plainText: string, htmlText = ''): string[][] | null {
  return parseDelimitedTable(plainText, htmlText)?.rows ?? null;
}

// Preserve source identity through both object spread and the established
// parse → edit rows in place → format API. Neither registry retains a dialog.
const owner = Symbol('tableSource');
const originals = new WeakMap<string[][], TableSource>();

export function parseExistingTabular(src: string) {
  const source = parseTableSource(src);
  if (!canEditTable(source)) return null;
  const rows = source.rows.map(row => row.cells.map(c => tableText(source, c)));
  originals.set(rows, source);
  return {
    rows,
    aligns: [...source.aligns],
    booktabs: source.rules.some(r => /^(?:toprule|midrule|bottomrule)$/.test(r.name)),
    hasHeader: source.rules.some(r => r.name === 'midrule') || (rows.length > 1 && detectHeaderRow(rows)),
    caption: source.captions[0] ? tableText(source, source.captions[0]) : '',
    label: source.labels[0] ? tableText(source, source.labels[0]) : '',
    [owner]: source,
  };
}

function renderExisting(source: TableSource, options: BooktabsFormatOptions): string {
  const edits: TableChange[] = [];
  const reject = (): never => { throw new Error(t('table.editSource')); };
  if (source.rows.length !== options.rows.length) return reject();
  for (let r = 0; r < source.rows.length; r++) {
    const { cells } = source.rows[r];
    if (options.rows[r].length !== cells.length) return reject();
    cells.forEach(({ from, to }, c) => edits.push({ from, to, insert: options.rows[r][c] }));
  }
  const cap = source.captions[0];
  if (cap && options.caption !== undefined) edits.push({ from: cap.from, to: cap.to, insert: options.caption });
  if ((!cap && options.caption) || (options.label !== undefined &&
      options.label !== (source.labels[0] ? tableText(source, source.labels[0]) : ''))) return reject();
  return patchTableSource(source, edits)?.latex ?? reject();
}

function formatCellForColumn(raw: string, align: ColumnAlign, isHeaderCell: boolean, escapeCells: boolean): string {
  if (align === 'S') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (isHeaderCell || isMissingPlaceholder(trimmed) || !isSiunitxCompatibleCell(trimmed)) {
      const inner = escapeCells ? escapeLatexCell(trimmed) : trimmed;
      return inner.startsWith('{') && inner.endsWith('}') ? inner : `{${inner}}`;
    }
    return trimmed.replace(/\u2212/g, '-').replace(/\s*(?:±|\+\/-)\s*/g, ' \\pm ');
  }
  return escapeCells ? escapeLatexCell(raw) : raw;
}

export function formatBooktabsLatex(options: BooktabsFormatOptions): string {
  const source = options[owner] ?? originals.get(options.rows);
  if (source) return renderExisting(source, options);
  const rows = options.rows.length ? padRaggedRows(options.rows) : [['']];
  const booktabs = options.booktabs ?? true;
  const wrapTableEnv = options.wrapTableEnv ?? true;
  const escapeCells = options.escapeCells ?? true;
  const alignColumns = options.alignColumns ?? true;
  const hasHeader = options.hasHeader ?? detectHeaderRow(rows);
  const colCount = Math.max(1, rows[0]?.length || 0, options.aligns?.length || 0);

  let aligns: ColumnAlign[];
  if (options.aligns && options.aligns.length > 0) {
    aligns = Array.from({ length: colCount }, (_, i) => options.aligns![i] || 'l');
    if (options.siunitx) {
      const inferredS = inferColumnAlignments(rows, { hasHeader, siunitx: true });
      aligns = aligns.map((a, i) => (a === 'r' && inferredS[i] === 'S' ? 'S' : a));
    }
  } else {
    aligns = inferColumnAlignments(rows, { hasHeader, siunitx: Boolean(options.siunitx) });
  }

  const formattedRows = rows.map((row, r) =>
    Array.from({ length: colCount }, (_, c) =>
      formatCellForColumn(row[c] ?? '', aligns[c], hasHeader && r === 0, escapeCells),
    ),
  );

  const colWidths = Array.from({ length: colCount }, (_, c) => {
    if (!alignColumns) return 0;
    let w = 0;
    for (const fr of formattedRows) w = Math.max(w, fr[c].length);
    return Math.min(36, w);
  });

  const padCell = (val: string, colIdx: number, isHeaderCell: boolean): string => {
    const target = colWidths[colIdx];
    if (!alignColumns || val.length >= target) return val;
    const pad = ' '.repeat(target - val.length);
    const al = aligns[colIdx];
    return !isHeaderCell && (al === 'r' || al === 'S') ? pad + val : val + pad;
  };

  const ind = wrapTableEnv ? '  ' : '';
  const lines: string[] = [];
  if (wrapTableEnv) {
    lines.push('\\begin{table}[htbp]', '  \\centering');
    if (options.caption) lines.push(`  \\caption{${options.caption}}`);
    if (options.label) lines.push(`  \\label{${options.label}}`);
  }
  lines.push(`${ind}\\begin{tabular}{${aligns.join('')}}`, `${ind}  ${booktabs ? '\\toprule' : '\\hline'}`);
  formattedRows.forEach((fRow, r) => {
    const isHdr = hasHeader && r === 0;
    lines.push(`${ind}  ${fRow.map((val, c) => padCell(val, c, isHdr)).join(' & ')} \\\\`);
    if (isHdr && formattedRows.length > 1) {
      lines.push(`${ind}  ${booktabs ? '\\midrule' : '\\hline'}`);
    }
  });
  lines.push(`${ind}  ${booktabs ? '\\bottomrule' : '\\hline'}`, `${ind}\\end{tabular}`);
  if (wrapTableEnv) lines.push('\\end{table}');
  return lines.join('\n') + '\n';
}

export function generateLatexTable(o: {
  rows: string[][];
  aligns: ColumnAlign[];
  booktabs: boolean;
  wrapTableEnv: boolean;
  caption: string;
  label: string;
  escapeCells: boolean;
  hasHeader?: boolean;
  siunitx?: boolean;
}): string {
  return formatBooktabsLatex({
    [owner]: (o as BooktabsFormatOptions)[owner],
    rows: o.rows,
    aligns: o.aligns,
    hasHeader: o.hasHeader ?? o.rows.length > 1,
    booktabs: o.booktabs,
    siunitx: o.siunitx,
    wrapTableEnv: o.wrapTableEnv,
    caption: o.caption,
    label: o.label,
    escapeCells: o.escapeCells,
  });
}

interface TableUndoSnapshot {
  rows: string[][];
  aligns: ColumnAlign[];
  hasHeader: boolean;
  siunitx: boolean;
  escapeCells: boolean;
  pasteMeta: string;
}

export function openTableWorkbench(opts: {
  anchor?: { left: number; bottom: number } | null;
  offset?: number;
  existingSource?: string;
  initialRows?: string[][];
  onApply: (latex: string, plan?: TablePatch) => boolean | void;
}): void {
  if (opts.existingSource !== undefined) {
    openExistingTable(opts.existingSource, plan => opts.onApply(plan.latex, plan) !== false, opts.anchor, opts.offset);
    return;
  }
  let rows = opts.initialRows || [
    [t('table.sampleMethod'), t('table.sampleAccuracy'), t('table.sampleTime')],
    [t('table.sampleBaseline'), '91.4', '2.1'],
    [t('table.sampleOurs'), '95.8', '1.4'],
  ];
  let hasHeader = detectHeaderRow(rows);
  let siunitx = false;
  let aligns: ColumnAlign[] = inferColumnAlignments(rows, { hasHeader, siunitx });
  let booktabs = true;
  let wrapTableEnv = true;
  let caption = '';
  let label = '';
  let escapeCells = true;
  let pasteMeta = '';

  const undoStack: TableUndoSnapshot[] = [];
  const snapshotState = (): TableUndoSnapshot => ({
    rows: rows.map((r) => [...r]),
    aligns: [...aligns],
    hasHeader,
    siunitx,
    escapeCells,
    pasteMeta,
  });
  const pushUndo = () => {
    undoStack.push(snapshotState());
    if (undoStack.length > 40) undoStack.shift();
    syncUndoButton();
  };

  const { backdrop, box, close } = mountModal({
    html: `<div class="wb-header"><div style="display:flex;align-items:center;gap:8px;min-width:0"><strong class="wb-header-title">${t('chipTable')}</strong><span class="tb-paste-meta" id="tb-paste-meta" hidden></span></div><div class="wb-toolbar"><button class="btn-subtle" id="tb-paste">${t('table.paste')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-add-row">${t('formula.row')}</button><button class="btn-subtle" id="tb-del-row">${t('formula.row2')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-add-col">${t('formula.col')}</button><button class="btn-subtle" id="tb-del-col">${t('formula.col2')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-undo" disabled>${t('menuUndo')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:16px;gap:12px"><div id="tb-grid-wrap" class="wb-table-wrap"></div><pre id="tb-code-preview" class="wb-code-preview"></pre></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${t('table.options')}</div><label class="toggle-row"><span>${t('table.booktabs')}</span><input type="checkbox" id="tb-booktabs" ${booktabs ? 'checked' : ''} /></label><label class="toggle-row"><span>${t('table.headerRule')}</span><input type="checkbox" id="tb-header" ${hasHeader ? 'checked' : ''} /></label><label class="toggle-row"><span>${t('table.tableWrapper')}</span><input type="checkbox" id="tb-wrap" ${wrapTableEnv ? 'checked' : ''} /></label><label class="toggle-row"><span>${t('table.escapeSpecials')}</span><input type="checkbox" id="tb-escape" ${escapeCells ? 'checked' : ''} /></label><label class="toggle-row"><span>${t('table.siunitxSCols')}</span><input type="checkbox" id="tb-siunitx" ${siunitx ? 'checked' : ''} /></label></div>
          <div class="wb-section"><div class="wb-section-title">${t('table.captionLabel')}</div><div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 54px">${t('table.caption')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="tb-cap" value="${escHtml(caption)}" placeholder="${t('table.tableCaption')}" /></div><div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 54px">${t('comp.label')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="tb-lbl" value="${escHtml(label)}" placeholder="tab:results" /></div></div>
          <div class="wb-section"><div class="wb-section-title">${t('table.alignment')}</div><div id="tb-align-row" style="display:flex;flex-wrap:wrap;gap:5px"></div></div>
        </div>
      </div>
      <div class="workbench-foot"><span style="font-size:12px;color:var(--accent-danger)"></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="tb-cancel">${t('setCancel')}</button><button class="btn-save" id="tb-apply">${t('beamer.apply')}</button></div></div>`,
  });

  const gridWrap = qs(box, '#tb-grid-wrap');
  const codePrev = qs(box, '#tb-code-preview');
  const alignRow = qs(box, '#tb-align-row');
  const metaEl = qs(box, '#tb-paste-meta');
  const undoBtn = qs<HTMLButtonElement>(box, '#tb-undo');
  const headerChk = qs<HTMLInputElement>(box, '#tb-header');
  const escapeChk = qs<HTMLInputElement>(box, '#tb-escape');
  const siunitxChk = qs<HTMLInputElement>(box, '#tb-siunitx');

  const syncUndoButton = () => {
    undoBtn.disabled = undoStack.length === 0;
  };
  const syncCheckboxes = () => {
    headerChk.checked = hasHeader;
    escapeChk.checked = escapeCells;
    siunitxChk.checked = siunitx;
    metaEl.textContent = pasteMeta;
    metaEl.hidden = !pasteMeta;
  };
  const updatePreview = () => {
    codePrev.textContent = formatBooktabsLatex({
      rows,
      aligns,
      hasHeader,
      booktabs,
      siunitx,
      wrapTableEnv,
      caption,
      label,
      escapeCells,
    });
  };
  const performUndo = (): boolean => {
    const prev = undoStack.pop();
    if (!prev) return false;
    rows = prev.rows;
    aligns = prev.aligns;
    hasHeader = prev.hasHeader;
    siunitx = prev.siunitx;
    escapeCells = prev.escapeCells;
    pasteMeta = prev.pasteMeta;
    syncUndoButton();
    syncCheckboxes();
    renderAll();
    return true;
  };

  const applyPaste = (parsedClip: ParsedDelimitedTable | null): boolean => {
    if (!parsedClip) return false;
    pushUndo();
    rows = parsedClip.rows.map((r) => [...r]);
    hasHeader = parsedClip.hasHeader;
    aligns = siunitx ? [...parsedClip.suggestedAligns] : [...parsedClip.aligns];
    escapeCells = true;
    const fmtLabel = parsedClip.delimiter === 'html' ? 'Excel/HTML' : parsedClip.delimiter === 'semicolon' ? 'CSV' : parsedClip.delimiter.toUpperCase();
    pasteMeta = `${fmtLabel} · ${rows.length}×${aligns.length}`;
    syncCheckboxes();
    renderAll();
    if (document.activeElement instanceof HTMLInputElement && gridWrap.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    return true;
  };

  const alignLabel = (al: ColumnAlign): string => {
    if (al === 'S') return 'S';
    return al === 'l' ? t('table.l') : al === 'c' ? t('table.c') : t('table.r');
  };
  const nextAlign = (al: ColumnAlign): ColumnAlign => (al === 'l' ? 'c' : al === 'c' ? 'r' : al === 'r' ? 'S' : 'l');

  const renderAll = () => {
    const tbl = document.createElement('table');
    tbl.className = 'wb-cell-table';
    rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((cell, c) => {
        const td = document.createElement(hasHeader && r === 0 ? 'th' : 'td');
        const inp = document.createElement('input');
        inp.value = cell;
        inp.style.textAlign = aligns[c] === 'r' || aligns[c] === 'S' ? 'right' : aligns[c] === 'c' ? 'center' : 'left';
        let cellDirtyInFocus = false;
        inp.onfocus = () => { cellDirtyInFocus = false; };
        inp.oninput = () => {
          if (!cellDirtyInFocus) {
            pushUndo();
            cellDirtyInFocus = true;
          }
          rows[r][c] = inp.value;
          updatePreview();
        };
        td.appendChild(inp);
        tr.appendChild(td);
      });
      tbl.appendChild(tr);
    });
    gridWrap.innerHTML = '';
    gridWrap.appendChild(tbl);
    alignRow.innerHTML = '';
    aligns.forEach((al, c) => {
      const b = document.createElement('button');
      b.className = `btn-subtle tb-align-btn${al === 'S' ? ' is-siunitx' : ''}`;
      b.style.height = '26px';
      b.textContent = t('table.col', { v0: c + 1, v1: alignLabel(al) });
      b.onclick = () => {
        pushUndo();
        aligns[c] = nextAlign(al);
        siunitx = aligns.includes('S');
        syncCheckboxes();
        renderAll();
      };
      alignRow.appendChild(b);
    });
    syncCheckboxes();
    updatePreview();
  };

  qs(box, '#tb-add-row').onclick = () => { pushUndo(); rows.push(Array(aligns.length).fill('')); renderAll(); };
  qs(box, '#tb-del-row').onclick = () => { if (rows.length > 1) { pushUndo(); rows.pop(); renderAll(); } };
  qs(box, '#tb-add-col').onclick = () => { pushUndo(); aligns.push('r'); rows.forEach((r) => r.push('')); renderAll(); };
  qs(box, '#tb-del-col').onclick = () => { if (aligns.length > 1) { pushUndo(); aligns.pop(); rows.forEach((r) => r.pop()); renderAll(); } };
  undoBtn.onclick = () => { performUndo(); };

  qs(box, '#tb-paste').onclick = async () => {
    try {
      let plain = '';
      let html = '';
      if (typeof navigator.clipboard?.read === 'function') {
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
            if (!plain && item.types.includes('text/plain')) plain = await (await item.getType('text/plain')).text();
          }
        } catch { /* fallback to readText */ }
      }
      if (!plain && !html && typeof navigator.clipboard?.readText === 'function') {
        plain = await navigator.clipboard.readText();
      }
      applyPaste(parseDelimitedTable(plain, html));
    } catch { /* clipboard unavailable */ }
  };

  backdrop.addEventListener('paste', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target && (target.id === 'tb-cap' || target.id === 'tb-lbl')) return;
    const plain = ev.clipboardData?.getData('text/plain') || '';
    const html = ev.clipboardData?.getData('text/html') || '';
    if (applyPaste(parseDelimitedTable(plain, html))) {
      ev.preventDefault();
    }
  });

  box.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'z') {
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.id === 'tb-cap' || active.id === 'tb-lbl')) return;
      if (undoStack.length > 0 && performUndo()) {
        ev.preventDefault();
      }
    }
  });

  qs<HTMLInputElement>(box, '#tb-booktabs').onchange = (e) => { booktabs = (e.target as HTMLInputElement).checked; updatePreview(); };
  headerChk.onchange = (e) => { pushUndo(); hasHeader = (e.target as HTMLInputElement).checked; renderAll(); };
  qs<HTMLInputElement>(box, '#tb-wrap').onchange = (e) => { wrapTableEnv = (e.target as HTMLInputElement).checked; updatePreview(); };
  escapeChk.onchange = (e) => { escapeCells = (e.target as HTMLInputElement).checked; updatePreview(); };
  siunitxChk.onchange = (e) => {
    pushUndo();
    siunitx = (e.target as HTMLInputElement).checked;
    aligns = inferColumnAlignments(rows, { hasHeader, siunitx });
    renderAll();
  };
  qs<HTMLInputElement>(box, '#tb-cap').oninput = (e) => { caption = (e.target as HTMLInputElement).value; updatePreview(); };
  qs<HTMLInputElement>(box, '#tb-lbl').oninput = (e) => { label = (e.target as HTMLInputElement).value; updatePreview(); };
  qs(box, '#tb-cancel').onclick = close;
  qs(box, '#tb-apply').onclick = () => {
    const applied = opts.onApply(formatBooktabsLatex({
      rows,
      aligns,
      hasHeader,
      booktabs,
      siunitx,
      wrapTableEnv,
      caption,
      label,
      escapeCells,
    }));
    if (applied === false) {
      qs(box, '.workbench-foot > span').textContent = t('table.stale');
      return;
    }
    close();
  };
  syncUndoButton();
  renderAll();
}
