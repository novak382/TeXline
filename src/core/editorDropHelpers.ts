/**
 * Pure editor helpers for dragged figure insertion and Focus-mode title measurement.
 * Re-exported from `src/main.ts` for backwards-compatible unit test imports.
 */
import { tr, type Lang } from '../ui/i18n';

const _focusMeterCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
const _graphemeSeg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new (Intl as any).Segmenter(undefined, { granularity: 'grapheme' }) : null;

export const DROPPABLE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'pdf', 'svg', 'webp', 'eps']);

export function isDroppableImagePath(filePath: string): boolean {
  const clean = (filePath || '').trim().replace(/[\\/]+$/, '');
  const base = clean.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot >= base.length - 1) return false;
  return DROPPABLE_IMAGE_EXTS.has(base.slice(dot + 1).toLowerCase());
}

export function buildDropDedupSignature(namesOrPaths: string[]): string {
  return namesOrPaths
    .map((p) => (p || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.toLowerCase() || '')
    .filter(Boolean)
    .sort()
    .join('|');
}

export function detectDocumentUsesSubcaption(docText: string): boolean {
  const head = (docText || '').slice(0, 8000);
  return /^[^%\n]*\\usepackage(?:\[[^\]]*\])?\{[^}]*\bsubcaption\b[^}]*\}/m.test(head);
}

export function sanitizeFigureLabelStem(relPath: string): string {
  const cleanRel = (relPath || '').replace(/\\/g, '/');
  const rawStem = cleanRel.split('/').pop()?.replace(/\.[^.]+$/, '') || 'figure';
  const safe = rawStem.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return safe || 'figure';
}

export function buildDroppedFiguresSnippet(
  relPaths: string[],
  opts: { lang: Lang; useSubcaption?: boolean; docText?: string },
): { snippet: string; cursorOffset: number } {
  const cleaned = relPaths.map((p) => p.replace(/\\/g, '/').trim()).filter(Boolean);
  if (!cleaned.length) return { snippet: '', cursorOffset: 0 };
  const capWord = tr(opts.lang, 'app.caption');
  if (cleaned.length === 1) {
    const stem = sanitizeFigureLabelStem(cleaned[0]);
    const snippet = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.78\\linewidth]{${cleaned[0]}}\n  \\caption{${capWord}}\n  \\label{fig:${stem}}\n\\end{figure}\n`;
    return { snippet, cursorOffset: snippet.indexOf('\\caption{') + 9 };
  }

  const useSub = opts.useSubcaption ?? detectDocumentUsesSubcaption(opts.docText || '');
  const usedStems = new Set<string>();
  const uniqueStem = (base: string): string => {
    let cand = base;
    for (let i = 2; usedStems.has(cand); i++) cand = `${base}-${i}`;
    usedStems.add(cand);
    return cand;
  };

  const parts: string[] = ['\\begin{figure}[htbp]', '  \\centering'];
  const firstStem = sanitizeFigureLabelStem(cleaned[0]);
  for (let i = 0; i < cleaned.length; i++) {
    const p = cleaned[i];
    const stem = uniqueStem(sanitizeFigureLabelStem(p));
    const isLast = i === cleaned.length - 1;
    const isLeftCol = i % 2 === 0;
    const tail = !isLast && isLeftCol ? '\\hfill' : '';
    if (useSub) {
      parts.push(
        '  \\begin{subfigure}[b]{0.48\\linewidth}',
        '    \\centering',
        `    \\includegraphics[width=\\linewidth]{${p}}`,
        `    \\caption{${stem}}`,
        `    \\label{fig:${stem}}`,
        `  \\end{subfigure}${tail}`,
      );
    } else {
      parts.push(
        '  \\begin{minipage}[b]{0.48\\linewidth}',
        '    \\centering',
        `    \\includegraphics[width=\\linewidth]{${p}}`,
        `  \\end{minipage}${tail}`,
      );
    }
    if (!isLast && !isLeftCol) {
      parts.push('  \\par\\medskip');
    }
  }
  const groupStem = uniqueStem(`${firstStem}-group`);
  parts.push(`  \\caption{${capWord}}`, `  \\label{fig:${groupStem}}`, '\\end{figure}\n');
  const snippet = parts.join('\n');
  return { snippet, cursorOffset: snippet.lastIndexOf('\\caption{') + 9 };
}

export function fitFocusName(slot: HTMLElement | null): void {
  const el = slot?.querySelector<HTMLElement>('#focus-island-title');
  if (!slot || !el) return;
  const name = slot.dataset.name || '';
  const width = slot.clientWidth;
  if (!name || !_focusMeterCtx || width <= 2) { el.textContent = name; return; }
  const font = getComputedStyle(el);
  _focusMeterCtx.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
  const fits = (s: string) => _focusMeterCtx.measureText(s).width <= width + 2;
  if (fits(name)) { el.textContent = name; return; }
  const chars: string[] = _graphemeSeg ? Array.from(_graphemeSeg.segment(name), (p: any) => p.segment) : Array.from(name);
  let lo = 0, hi = chars.length;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(chars.slice(0, mid).join('') + '…')) lo = mid; else hi = mid - 1; }
  el.textContent = (chars.slice(0, lo).join('').replace(/[.…\u3002\s]+$/u, '') || chars[0] || '') + '…';
}
