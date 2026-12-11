import { createModalShell, escHtml } from '../../ui/dom';
import { L, type Lang } from '../../ui/i18n';

export interface WordCountSummary {
  words: number;
  cjkChars: number;
  totalUnits: number;
  sections: { title: string; words: number; cjkChars: number; totalUnits: number }[];
}

function stripLatexToProse(raw: string): string {
  const noVerb = raw
    .replace(/\\begin\{(verbatim|Verbatim|lstlisting|minted|comment|equation\*?|align\*?|gather\*?|multline\*?|alignat\*?|flalign\*?|eqnarray\*?|displaymath)\}[\s\S]*?\\end\{\1\}/g, ' ');
  const lines = noVerb.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    let clean = line;
    const pct = clean.indexOf('%');
    if (pct >= 0) {
      for (let i = pct; i < clean.length; i++) {
        if (clean[i] === '%') {
          let bs = 0;
          for (let j = i - 1; j >= 0 && clean[j] === '\\'; j--) bs++;
          if ((bs & 1) === 0) { clean = clean.slice(0, i); break; }
        }
      }
    }
    out.push(clean);
  }
  return out.join('\n')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
    .replace(/\\\([\s\S]*?\\\)/g, ' ')
    .replace(/(?<!\\)\$(?!\$)([^$\n]*?)(?<!\\)\$/g, ' ')
    .replace(/\\(?:label|ref|eqref|cref|Cref|pageref|autoref|cite[a-z]*|bibliography|bibliographystyle|input|include|subfile|includegraphics|usepackage|documentclass|begin|end)(?:\[[^\]]*\])?\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[{}[\]$~_^&]/g, ' ');
}

function countProseSegment(text: string): { words: number; cjkChars: number; totalUnits: number } {
  const prose = stripLatexToProse(text);
  const cjkRe = /\p{Script=Han}/gu;
  let cjkChars = 0;
  while (cjkRe.exec(prose) !== null) cjkChars++;
  const latinText = prose.replace(/\p{Script=Han}/gu, ' ');
  const words = (latinText.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) || []).length;
  return { words, cjkChars, totalUnits: words + cjkChars };
}

export function computeLatexWordCount(source: string): WordCountSummary {
  const bd = source.indexOf('\\begin{document}');
  const ed = source.lastIndexOf('\\end{document}');
  const body = bd >= 0
    ? source.slice(bd + 16, ed > bd ? ed : source.length)
    : source;

  const secRe = /^\s*\\(?:part|chapter|section|subsection)\*?(?:\[[^\]]*\])?\{([^}]*)\}/gm;
  const markers: { title: string; start: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = secRe.exec(body)) !== null) {
    markers.push({ title: m[1].replace(/\\[a-zA-Z]+\s*/g, '').trim() || L('(无标题)', '(Untitled)'), start: m.index });
  }

  const total = countProseSegment(body);
  const sections: WordCountSummary['sections'] = [];
  if (markers.length) {
    if (markers[0].start > 20) {
      const lead = countProseSegment(body.slice(0, markers[0].start));
      if (lead.totalUnits > 0) sections.push({ title: L('摘要 / 引言', 'Abstract / Intro'), ...lead });
    }
    for (let i = 0; i < markers.length; i++) {
      const seg = body.slice(markers[i].start, i + 1 < markers.length ? markers[i + 1].start : body.length);
      sections.push({ title: markers[i].title, ...countProseSegment(seg) });
    }
  }
  return { ...total, sections };
}

export function formatWordCountBadge(summary: WordCountSummary, lang: Lang): string {
  if (lang === 'en') return `${summary.totalUnits.toLocaleString()} words`;
  if (summary.cjkChars > 0 && summary.words > 0) return `${summary.totalUnits.toLocaleString()} 字词`;
  return summary.cjkChars > 0 ? `${summary.cjkChars.toLocaleString()} 字` : `${summary.words.toLocaleString()} 词`;
}

export function openWordCountModal(source: string, lang: Lang): void {
  const summary = computeLatexWordCount(source);
  const en = lang === 'en';
  const rows = summary.sections.map((s) =>
    `<div class="ext-cmd-row"><span>${escHtml(s.title)}</span><span style="color:var(--ink-muted);font-variant-numeric:tabular-nums">${en ? `${s.totalUnits.toLocaleString()} (${s.words}w / ${s.cjkChars}c)` : `${s.totalUnits.toLocaleString()}（中文 ${s.cjkChars} · 英文 ${s.words}）`}</span></div>`
  ).join('');
  const { body } = createModalShell({
    title: en ? 'Word & Character Count' : '字数与篇幅统计',
    width: 480,
    bodyHtml: `
      <div class="ext-cmd-row" style="margin-bottom:10px;background:var(--bg-subtle)">
        <strong>${en ? 'Total body units' : '正文合计'}</strong>
        <span style="font-variant-numeric:tabular-nums">${en ? `${summary.totalUnits.toLocaleString()} (${summary.words} words · ${summary.cjkChars} CJK)` : `${summary.totalUnits.toLocaleString()}（中文 ${summary.cjkChars} · 英文词 ${summary.words}）`}</span>
      </div>
      ${rows ? `<div style="display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto">${rows}</div>` : `<div style="color:var(--ink-muted);font-size:12.4px">${en ? 'No section headings in body' : '正文暂无分节标题'}</div>`}
    `,
    footerHtml: `<button type="button" class="btn-subtle" data-close>${en ? 'Close' : '关闭'}</button>`,
  });
  body.querySelector<HTMLElement>('[data-close]')?.focus();
}
