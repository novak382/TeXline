import { L, isEnUi } from '../../ui/i18n';

export interface BeamerFrame {
  index: number; title: string; subtitle: string; sectionTitle: string;
  startOffset: number; endOffset: number; startLine: number; endLine: number;
  isCover: boolean; isBackup: boolean; isAgainFrame: boolean; againTarget?: string;
  frameLabel: string; hasExplicitLabel: boolean; estimatedSteps: number; notes: string[]; rawSource: string;
}
export interface BeamerDocMeta { title: string; subtitle: string; author: string; institute: string; date: string; theme: string; colorTheme: string; fontTheme: string; aspectRatio: string; }
export interface BeamerLayoutCard { id: string; name: string; schematic: string; template: string; isCustom?: boolean; }

export function getBuiltinBeamerLayouts(): BeamerLayoutCard[] {
  const en = isEnUi();
  return [
    { id: 'bullets', name: en ? 'Bullet Points' : '要点列表', schematic: '▪ ────\n▪ ────\n▪ ────', template: en ? `\\begin{frame}{New Slide}\n  \\begin{itemize}\n    \\item First point\n    \\item Second point\n    \\item Third point\n  \\end{itemize}\n\\end{frame}\n` : `\\begin{frame}{新幻灯片}\n  \\begin{itemize}\n    \\item 要点一\n    \\item 要点二\n    \\item 要点三\n  \\end{itemize}\n\\end{frame}\n` },
    { id: 'columns', name: en ? 'Two Columns' : '双栏对比', schematic: '┌──┐ ┌──┐\n│  │ │  │\n└──┘ └──┘', template: en ? `\\begin{frame}{Comparison}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      Left column\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      Right column\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` : `\\begin{frame}{双栏对比}\n  \\begin{columns}[T]\n    \\begin{column}{0.48\\textwidth}\n      左侧内容\n    \\end{column}\n    \\begin{column}{0.48\\textwidth}\n      右侧内容\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` },
    { id: 'figure', name: en ? 'Figure & Notes' : '图文并排', schematic: en ? '┌──┐ ───\n│Fg│ ───\n└──┘ ───' : '┌──┐ ───\n│图│ ───\n└──┘ ───', template: en ? `\\begin{frame}{Figure Overview}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{Figure area}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item Key observation\n        \\item Takeaway\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` : `\\begin{frame}{图文说明}\n  \\begin{columns}[c]\n    \\begin{column}{0.52\\textwidth}\n      \\centering\n      % \\includegraphics[width=\\linewidth]{figures/example.png}\n      \\fbox{图示区域}\n    \\end{column}\n    \\begin{column}{0.44\\textwidth}\n      \\begin{itemize}\n        \\item 核心现象\n        \\item 结论解读\n      \\end{itemize}\n    \\end{column}\n  \\end{columns}\n\\end{frame}\n` },
    { id: 'formula', name: en ? 'Key Equation' : '核心公式', schematic: '  f(x)=…\n ────────', template: en ? `\\begin{frame}{Main Identity}\n  The key determinant identity reads:\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n` : `\\begin{frame}{核心推导}\n  主要恒等式如下：\n  \\begin{align*}\n    \\det(I - u B) &= (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n  \\end{align*}\n\\end{frame}\n` },
    { id: 'theorem', name: en ? 'Theorem Box' : '定理框', schematic: en ? '┌ Thm ───┐\n│  …     │\n└────────┘' : '┌ 定理 ──┐\n│  …    │\n└───────┘', template: en ? `\\begin{frame}{Main Theorem}\n  \\begin{theorem}[Spectral Bound]\n    Under regularity conditions, the estimator satisfies a uniform convergence rate.\n  \\end{theorem}\n\\end{frame}\n` : `\\begin{frame}{主要定理}\n  \\begin{theorem}[核心估计]\n    在适当正则条件下，估计量满足一致收敛界。\n  \\end{theorem}\n\\end{frame}\n` },
    { id: 'example', name: en ? 'Example Card' : '示例卡片', schematic: en ? '┌ Ex ────┐\n│  …     │\n└────────┘' : '┌ 示例 ──┐\n│  …    │\n└───────┘', template: en ? `\\begin{frame}{Numerical Example}\n  \\begin{example}\n    For $n = 1000, c = 3$, the spectral gap cleanly separates from the bulk.\n  \\end{example}\n\\end{frame}\n` : `\\begin{frame}{数值示例}\n  \\begin{example}\n    给定参数 $n = 1000, c = 3$，谱间隙呈现显著分离。\n  \\end{example}\n\\end{frame}\n` },
  ];
}
export const BUILTIN_BEAMER_LAYOUTS: BeamerLayoutCard[] = getBuiltinBeamerLayouts();

export const isBeamerDocument = (text: string) => /\\documentclass(?:\[[^\]]*\])?\{(?:ctex)?beamer\}/.test(text.slice(0, 4096));

export function hasBalancedBraces(s: string): boolean {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') d++; else if (s[i] === '}' && --d < 0) return false;
  }
  return d === 0;
}

const lineNumberAt = (t: string, off: number) => { let l = 1; for (let i = 0; i < off && i < t.length; i++) if (t[i] === '\n') l++; return l; };

function extractGroup(text: string, openIdx: number): { content: string; endIdx: number } | null {
  if (text[openIdx] !== '{') return null;
  let d = 1, i = openIdx + 1;
  while (i < text.length && d > 0) {
    if (text[i] === '\\') { i += 2; continue; }
    if (text[i] === '{') d++; else if (text[i] === '}') d--;
    i++;
  }
  return d === 0 ? { content: text.slice(openIdx + 1, i - 1), endIdx: i } : null;
}

function advanceFrameHeader(raw: string): { cur: number; frameLabel: string } {
  let cur = '\\begin{frame}'.length, frameLabel = '';
  const skipWs = () => { while (cur < raw.length && /\s/.test(raw[cur])) cur++; };
  skipWs();
  if (raw[cur] === '<') { const gt = raw.indexOf('>', cur); if (gt !== -1) cur = gt + 1; }
  skipWs();
  if (raw[cur] === '[') {
    const rb = raw.indexOf(']', cur);
    if (rb !== -1) { frameLabel = /label\s*=\s*([a-zA-Z0-9_:\-]+)/.exec(raw.slice(cur + 1, rb))?.[1] || ''; cur = rb + 1; }
  }
  skipWs();
  return { cur, frameLabel };
}

function extractNotes(src: string): string[] {
  const out: string[] = [], re = /\\note(?:\[[^\]]*\])?(?:<[^>]*>)?\{/g; let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) { const g = extractGroup(src, m.index + m[0].length - 1); if (g) { out.push(g.content.trim()); re.lastIndex = g.endIdx; } }
  return out;
}

function estimateOverlaySteps(src: string): number {
  let steps = 1 + (src.match(/\\pause\b/g) || []).length;
  for (const m of src.matchAll(/<([0-9,\-]+)>/g)) for (const n of m[1].match(/\d+/g) || []) steps = Math.max(steps, parseInt(n, 10));
  return Math.min(40, steps);
}

export function parseBeamerFrames(text: string): BeamerFrame[] {
  const frames: BeamerFrame[] = [], labelTitleMap = new Map<string, string>();
  const markers: { offset: number; kind: 'section' | 'appendix'; title?: string }[] = [];
  for (const sm of text.matchAll(/^\s*\\section\*?(?:\[[^\]]*\])?\{([^}]*)\}/gm)) markers.push({ offset: sm.index!, kind: 'section', title: sm[1].trim() });
  const appIdx = text.search(/^\s*\\appendix\b/m); if (appIdx >= 0) markers.push({ offset: appIdx, kind: 'appendix' });
  markers.sort((a, b) => a.offset - b.offset);

  const contextAt = (off: number) => {
    let sectionTitle = '', isBackup = false;
    for (const mk of markers) { if (mk.offset > off) break; if (mk.kind === 'section') sectionTitle = mk.title || ''; else isBackup = true; }
    return { sectionTitle, isBackup };
  };

  const tokenRe = /\\begin\{frame\}|\\againframe(?:<[^>]*>)?(?:\[[^\]]*\])?\{([^}]+)\}/g; let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (text.slice(text.lastIndexOf('\n', m.index) + 1, m.index).includes('%')) continue;
    const ctx = contextAt(m.index);
    if (m[0].startsWith('\\againframe')) {
      const target = (m[1] || '').trim();
      frames.push({
        index: frames.length + 1, title: `${L('再次显示：', 'Again: ')}${labelTitleMap.get(target) || target}`, subtitle: '', sectionTitle: ctx.sectionTitle,
        startOffset: m.index, endOffset: m.index + m[0].length, startLine: lineNumberAt(text, m.index), endLine: lineNumberAt(text, m.index + m[0].length),
        isCover: false, isBackup: ctx.isBackup, isAgainFrame: true, againTarget: target, frameLabel: '', hasExplicitLabel: false, estimatedSteps: 1, notes: [], rawSource: m[0],
      });
      continue;
    }
    const endMatch = text.indexOf('\\end{frame}', m.index); if (endMatch === -1) break;
    const endOffset = endMatch + 11, raw = text.slice(m.index, endOffset); tokenRe.lastIndex = endOffset;
    let { cur, frameLabel } = advanceFrameHeader(raw), title = '', subtitle = '';
    if (raw[cur] === '{') {
      const g1 = extractGroup(raw, cur);
      if (g1) {
        title = g1.content.trim(); cur = g1.endIdx;
        while (cur < raw.length && /\s/.test(raw[cur])) cur++;
        if (raw[cur] === '{') subtitle = extractGroup(raw, cur)?.content.trim() || '';
      }
    }
    if (!title) { const ft = /\\frametitle(?:\[[^\]]*\])?\{/.exec(raw); if (ft) title = extractGroup(raw, ft.index + ft[0].length - 1)?.content.trim() || ''; }
    const isCover = /\\(?:titlepage|maketitle)\b/.test(raw);
    if (!title) title = isCover ? L('封面', 'Cover') : L(`无标题幻灯片 ${frames.length + 1}`, `Untitled Slide ${frames.length + 1}`);
    if (frameLabel) labelTitleMap.set(frameLabel, title);
    frames.push({
      index: frames.length + 1, title, subtitle, sectionTitle: ctx.sectionTitle, startOffset: m.index, endOffset,
      startLine: lineNumberAt(text, m.index), endLine: lineNumberAt(text, endOffset), isCover, isBackup: ctx.isBackup,
      isAgainFrame: false, frameLabel, hasExplicitLabel: Boolean(frameLabel) || /\\label\{[^}]+\}/.test(raw),
      estimatedSteps: estimateOverlaySteps(raw), notes: extractNotes(raw), rawSource: raw,
    });
  }
  return frames;
}

export function extractBeamerDocMeta(text: string): BeamerDocMeta {
  const preEnd = text.indexOf('\\begin{document}'), pre = preEnd > 0 ? text.slice(0, preEnd) : text.slice(0, 4096);
  const get = (cmd: string) => { const m = new RegExp(`\\\\${cmd}(?:\\[[^\\]]*\\])?\\{`).exec(pre); return m ? extractGroup(pre, m.index + m[0].length - 1)?.content.trim() || '' : ''; };
  return {
    title: get('title'), subtitle: get('subtitle'), author: get('author'), institute: get('institute'), date: get('date'),
    theme: get('usetheme') || 'default', colorTheme: get('usecolortheme') || 'default', fontTheme: get('usefonttheme') || 'default',
    aspectRatio: /\\documentclass\[[^\]]*aspectratio\s*=\s*(\d+)/.exec(pre)?.[1] || '169',
  };
}

export function applyBeamerDocMeta(text: string, meta: BeamerDocMeta): string {
  const preEnd = text.indexOf('\\begin{document}'); if (preEnd < 0) return text;
  let pre = text.slice(0, preEnd);
  const upsert = (cmd: string, val: string) => {
    const m = new RegExp(`(\\\\${cmd}(\\[[^\\]]*\\])?)\\{`).exec(pre);
    if (m) { const open = m.index + m[0].length - 1, g = extractGroup(pre, open); if (g) { pre = pre.slice(0, open + 1) + val + pre.slice(g.endIdx - 1); return; } }
    if (val.trim()) pre = pre.trimEnd() + `\n\\${cmd}{${val}}\n`;
  };
  upsert('title', meta.title); if (meta.subtitle || pre.includes('\\subtitle')) upsert('subtitle', meta.subtitle);
  upsert('author', meta.author); if (meta.institute || pre.includes('\\institute')) upsert('institute', meta.institute);
  upsert('date', meta.date);
  if (meta.theme && meta.theme !== 'default') upsert('usetheme', meta.theme);
  if (meta.colorTheme && meta.colorTheme !== 'default') upsert('usecolortheme', meta.colorTheme);
  if (meta.fontTheme && meta.fontTheme !== 'default') upsert('usefonttheme', meta.fontTheme);
  pre = pre.replace(/\\documentclass(?:\[([^\]]*)\])?(\{(?:ctex)?beamer\})/, (_f, opts, cls) => {
    const list = (opts || '').split(',').map((s: string) => s.trim()).filter((s: string) => s && !/^aspectratio\s*=/.test(s));
    if (meta.aspectRatio) list.push(`aspectratio=${meta.aspectRatio}`);
    return `\\documentclass[${list.join(',')}]${cls}`;
  });
  return pre + text.slice(preEnd);
}

export function updateFrameTitleInSource(frameSrc: string, newTitle: string): string {
  const ft = /\\frametitle(?:\[[^\]]*\])?\{/.exec(frameSrc);
  if (ft) { const o = ft.index + ft[0].length - 1, g = extractGroup(frameSrc, o); if (g) return frameSrc.slice(0, o + 1) + newTitle + frameSrc.slice(g.endIdx - 1); }
  const { cur } = advanceFrameHeader(frameSrc);
  if (frameSrc[cur] === '{') { const g = extractGroup(frameSrc, cur); if (g) return frameSrc.slice(0, cur + 1) + newTitle + frameSrc.slice(g.endIdx - 1); }
  return frameSrc.slice(0, cur) + `{${newTitle}}` + frameSrc.slice(cur);
}

export function updateFrameNotesInSource(frameSrc: string, notesText: string): string {
  let cleaned = frameSrc;
  const spans: [number, number][] = [], re = /\n?[ \t]*\\note(?:\[[^\]]*\])?(?:<[^>]*>)?\{/g; let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) { const g = extractGroup(cleaned, m.index + m[0].length - 1); if (g) { spans.push([m.index, g.endIdx]); re.lastIndex = g.endIdx; } }
  for (let i = spans.length - 1; i >= 0; i--) cleaned = cleaned.slice(0, spans[i][0]) + cleaned.slice(spans[i][1]);
  const paras = notesText.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean), endIdx = cleaned.lastIndexOf('\\end{frame}');
  return (!paras.length || endIdx < 0) ? cleaned : cleaned.slice(0, endIdx) + paras.map((p) => `  \\note{${p}}`).join('\n') + '\n' + cleaned.slice(endIdx);
}
