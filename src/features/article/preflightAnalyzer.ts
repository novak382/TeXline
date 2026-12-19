import { L } from '../../ui/i18n';

export type PreflightSeverity = 'error' | 'warning' | 'info';
export type PreflightCategory = 'ref' | 'cite' | 'env' | 'math' | 'typography' | 'figure' | 'log' | 'draft';

export interface PreflightFix {
  label: string;
  from: number;
  to: number;
  replacement: string;
  expectedOriginal: string;
}

export interface PreflightIssue {
  id: string;
  severity: PreflightSeverity;
  category: PreflightCategory;
  line: number;
  title: string;
  detail: string;
  fix?: PreflightFix;
}

export interface PreflightTodo {
  tag: 'TODO' | 'FIXME' | 'NOTE' | 'XXX' | 'HACK';
  line: number;
  text: string;
}

export interface PreflightStats {
  cjkChars: number;
  englishWords: number;
  totalWords: number;
  equations: number;
  theorems: number;
  figures: number;
  tables: number;
  labels: number;
  refs: number;
  citations: number;
}

export interface PreflightReport {
  stats: PreflightStats;
  issues: PreflightIssue[];
  todos: PreflightTodo[];
  elapsedMs: number;
}

export interface PreflightLogHazard {
  kind: 'overfull-hbox' | 'missing-char';
  line: number;
  endLine?: number;
  pt?: number;
  char?: string;
  codepoint?: string;
  font?: string;
  rawLine: string;
}

export interface PreflightInput {
  texSource: string;
  extraTexSources?: string[];
  bibKeys?: Set<string> | string[];
  bibSources?: string[];
  hasBibFile?: boolean;
  projectFigures?: string[];
  auxTexts?: string[];
  auxLabels?: ReadonlyMap<string, unknown> | Set<string>;
  compileLog?: string;
  overfullPtThreshold?: number;
}

const LITERAL_ENVS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment']);
const DISPLAY_MATH_ENVS = new Set('equation equation* align align* gather gather* multline multline* alignat alignat* flalign flalign* eqnarray eqnarray* displaymath'.split(' '));
const THEOREM_ENVS = new Set('theorem thm lemma lem proposition prop corollary cor definition defn def remark rem example ex assumption assump claim conjecture axiom'.split(' '));
const BARE_OP_RE = /(?<![\\a-zA-Z])(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|exp|det|lim|limsup|liminf|max|min|sup|inf|arg|ker|dim|hom|deg|gcd|Pr)(?=\s*[\(\[_^{]|(?=\s+[a-zA-Z\\]))/g;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const CJK_GLOBAL_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const BIB_META_TYPES = new Set(['comment', 'preamble', 'string']);
const ACTIONABLE_DRAFT_TAGS = new Set(['TODO', 'FIXME', 'XXX', 'HACK']);

const isEscaped = (s: string, idx: number) => {
  let bs = 0;
  for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++;
  return (bs & 1) === 1;
};
const normFig = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
const stripExt = (p: string) => p.replace(/\.(pdf|png|jpg|jpeg|eps|svg|tif|tiff|bmp)$/i, '');

export function isAbsoluteLocalPath(rawPath: string): boolean {
  const p = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!p) return false;
  if (/^[A-Za-z]:[\\/]/.test(p)) return true;
  if (/^\\\\/.test(p)) return true;
  if (p.startsWith('/')) return true;
  if (/^~[\\/]/.test(p)) return true;
  return false;
}

export function parseBibKeys(bibSources: string | string[]): Set<string> {
  const keys = new Set<string>();
  const list = Array.isArray(bibSources) ? bibSources : [bibSources];
  const entryRe = /@\s*([a-zA-Z]+)\s*[{(]\s*([^,\s}]+)\s*,/g;
  for (const raw of list) {
    if (!raw) continue;
    const cleaned = raw.replace(/\r\n?/g, '\n').replace(/^[ \t]*%.*$/gm, '');
    entryRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = entryRe.exec(cleaned)) !== null) {
      if (BIB_META_TYPES.has(m[1].toLowerCase())) continue;
      const key = m[2].trim();
      if (key) keys.add(key);
    }
  }
  return keys;
}

export function parseAuxDefinedLabels(auxTexts: string | string[]): { labels: Set<string>; bibcites: Set<string> } {
  const labels = new Set<string>();
  const bibcites = new Set<string>();
  const list = Array.isArray(auxTexts) ? auxTexts : [auxTexts];
  const labelRe = /\\newlabel\{([^}]+)\}\{/g;
  const citeRe = /\\bibcite\{([^}]+)\}\{/g;
  for (const raw of list) {
    if (!raw) continue;
    labelRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = labelRe.exec(raw)) !== null) {
      const k = m[1].trim();
      if (!k || k.endsWith('@cref')) continue;
      labels.add(k);
    }
    citeRe.lastIndex = 0;
    while ((m = citeRe.exec(raw)) !== null) {
      const k = m[1].trim();
      if (k) bibcites.add(k);
    }
  }
  return { labels, bibcites };
}

export function parseCompileLogHazards(
  logText: string,
  overfullPtThreshold = 10,
  sourceLines?: string[],
): PreflightLogHazard[] {
  if (!logText) return [];
  const hazards: PreflightLogHazard[] = [];
  const lines = logText.replace(/\r\n?/g, '\n').split('\n');
  const seenOverfull = new Set<string>();
  const seenMissingChar = new Set<string>();

  const findCharInSource = (ch: string, codepoint?: string): number => {
    if (!sourceLines?.length) return 1;
    let needle = ch;
    if (!needle && codepoint) {
      const cp = parseInt(codepoint.replace(/^U\+/i, ''), 16);
      if (Number.isFinite(cp)) {
        try { needle = String.fromCodePoint(cp); } catch { /* ignore */ }
      }
    }
    if (!needle) return 1;
    for (let i = 0; i < sourceLines.length; i++) {
      const { code } = scanLineCodeAndComment(sourceLines[i]);
      if (code.includes(needle)) return i + 1;
    }
    return 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];

    // 1. Overfull \hbox (X.XXpt too wide) ...
    if (rawLine.includes('Overfull \\hbox')) {
      const om = /Overfull \\hbox \(([0-9]+(?:\.[0-9]+)?)pt too wide\)(.*)/.exec(rawLine);
      if (om) {
        const pt = parseFloat(om[1]);
        if (Number.isFinite(pt) && pt > overfullPtThreshold) {
          const tail = `${om[2]} ${lines[i + 1] || ''}`;
          const rangeM = /at lines (\d+)--(\d+)/.exec(tail);
          const singleM = /at line (\d+)/.exec(tail);
          const line = rangeM ? parseInt(rangeM[1], 10) : singleM ? parseInt(singleM[1], 10) : 1;
          const endLine = rangeM ? parseInt(rangeM[2], 10) : undefined;
          const dedupKey = `${line}:${endLine || ''}:${pt.toFixed(1)}`;
          if (!seenOverfull.has(dedupKey)) {
            seenOverfull.add(dedupKey);
            hazards.push({ kind: 'overfull-hbox', line: Math.max(1, line), endLine, pt, rawLine });
          }
        }
      }
      continue;
    }

    // 2. Missing character: There is no <char> (U+XXXX) in font <font>!
    if (rawLine.includes('Missing character:')) {
      const mm = /Missing character:\s*There is no\s+(.+?)\s+(?:\((U\+[0-9A-Fa-f]{4,6})\)\s+)?in font\s+([^!]+)!?/.exec(rawLine);
      if (mm) {
        const ch = mm[1].trim();
        const codepoint = mm[2]?.toUpperCase();
        const font = mm[3].trim();
        const ctx = `${rawLine} ${lines[i + 1] || ''}`;
        const ctxLineM = /(?:at line (\d+)|\bl\.(\d+)\b)/.exec(ctx);
        const line = ctxLineM
          ? parseInt(ctxLineM[1] || ctxLineM[2], 10)
          : findCharInSource(ch, codepoint);
        const dedupKey = `${ch}:${codepoint || ''}:${font}:${line}`;
        if (!seenMissingChar.has(dedupKey)) {
          seenMissingChar.add(dedupKey);
          hazards.push({
            kind: 'missing-char',
            line: Math.max(1, line),
            char: ch,
            codepoint,
            font,
            rawLine,
          });
        }
      }
    }
  }

  return hazards;
}

function scanLineCodeAndComment(line: string): { rawCode: string; code: string; comment: string } {
  const n = line.length;
  const hasPercent = line.includes('%');
  const hasVerb = line.includes('\\verb') || line.includes('\\lstinline');
  if (!hasPercent && !hasVerb) {
    return { rawCode: line, code: line, comment: '' };
  }

  let masked: string[] | null = null;

  let i = 0;
  while (i < n) {
    const ch = line[i];

    if (ch === '%' && !isEscaped(line, i)) {
      const rawCode = line.slice(0, i);
      const code = masked ? masked.slice(0, i).join('') : rawCode;
      return { rawCode, code, comment: line.slice(i + 1) };
    }

    if (ch === '\\' && hasVerb && !isEscaped(line, i)) {
      let cmdEnd = -1;
      let isLstInline = false;
      if (line.startsWith('\\verb', i) && !/[a-zA-Z]/.test(line[i + 5] || '')) {
        cmdEnd = i + 5 + (line[i + 5] === '*' ? 1 : 0);
      } else if (line.startsWith('\\lstinline', i) && !/[a-zA-Z]/.test(line[i + 10] || '')) {
        isLstInline = true;
        cmdEnd = i + 10;
        if (line[cmdEnd] === '[') {
          const rb = line.indexOf(']', cmdEnd + 1);
          if (rb >= 0) cmdEnd = rb + 1;
        }
      }

      if (cmdEnd > i && cmdEnd < n) {
        const delim = line[cmdEnd];
        if (delim && !/[a-zA-Z\s]/.test(delim)) {
          let end = n;
          if (isLstInline && delim === '{') {
            let depth = 1;
            let j = cmdEnd + 1;
            while (j < n && depth > 0) {
              if (line[j] === '{') depth++;
              else if (line[j] === '}') depth--;
              j++;
            }
            end = j;
          } else {
            const closeIdx = line.indexOf(delim, cmdEnd + 1);
            end = closeIdx >= 0 ? closeIdx + 1 : n;
          }
          if (!masked) masked = line.split('');
          for (let k = i; k < end; k++) masked[k] = ' ';
          i = end;
          continue;
        }
      }
    }

    i++;
  }

  return { rawCode: line, code: masked ? masked.join('') : line, comment: '' };
}

function hasActiveBeginDocument(lines: string[]): boolean {
  let literalEnv: string | null = null;
  for (const rawLine of lines) {
    const { code } = scanLineCodeAndComment(rawLine);
    if (!code.includes('\\begin') && !code.includes('\\end')) continue;
    for (const em of code.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
      const kind = em[1];
      const name = em[2].trim();
      if (literalEnv) {
        if (kind === 'end' && name === literalEnv) literalEnv = null;
        continue;
      }
      if (kind === 'begin') {
        if (name === 'document') return true;
        if (LITERAL_ENVS.has(name)) literalEnv = name;
      }
    }
  }
  return false;
}

function stripTexTextCommands(mathSlice: string): string {
  if (!mathSlice.includes('\\')) return mathSlice;
  const re = /\\(?:text|textrm|textbf|textit|mathsf|texttt|mbox|hbox|operatorname\*?|label|tag)\s*\{/g;
  let m = re.exec(mathSlice);
  if (!m) return mathSlice;
  const out = mathSlice.split('');
  do {
    let depth = 1;
    let j = m.index + m[0].length;
    while (j < mathSlice.length && depth > 0) {
      if (mathSlice[j] === '\\') { j += 2; continue; }
      if (mathSlice[j] === '{') depth++;
      else if (mathSlice[j] === '}') depth--;
      j++;
    }
    for (let k = m.index; k < j && k < out.length; k++) out[k] = ' ';
  } while ((m = re.exec(mathSlice)) !== null);
  return out.join('');
}

function scanExtraTexSource(
  extra: string,
  definedLabels: Map<string, number>,
  extraBibItems: Set<string>,
  extraIncludedFigs: string[],
): void {
  const lines = extra.split('\n');
  let literalEnv: string | null = null;
  for (const rawLine of lines) {
    const { code } = scanLineCodeAndComment(rawLine);
    if (literalEnv) {
      if (new RegExp(`\\\\end\\s*\\{\\s*${literalEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(code)) {
        literalEnv = null;
      }
      continue;
    }
    const begM = /\\begin\s*\{([^}]+)\}/.exec(code);
    if (begM && LITERAL_ENVS.has(begM[1].trim())) {
      literalEnv = begM[1].trim();
      continue;
    }
    for (const m of code.matchAll(/\\label\{([^}]+)\}/g)) {
      const k = m[1].trim();
      if (k && !definedLabels.has(k)) definedLabels.set(k, 0);
    }
    for (const m of code.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      const k = m[1].trim();
      if (k) extraBibItems.add(k);
    }
    for (const m of code.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      const p = m[1].trim();
      if (p) extraIncludedFigs.push(p);
    }
  }
}

export function analyzeManuscriptPreflight(input: PreflightInput): PreflightReport {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const text = input.texSource.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const lineOffsets = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineOffsets.push(i + 1);

  const issues: PreflightIssue[] = [];
  const todos: PreflightTodo[] = [];
  let seq = 0;
  const push = (item: Omit<PreflightIssue, 'id'>) => issues.push({ ...item, id: `pf-${++seq}` });

  const definedLabels = new Map<string, number>();
  const extraBibItems = new Set<string>();
  const extraIncludedFigs: string[] = [];
  for (const extra of input.extraTexSources || []) {
    scanExtraTexSource(extra, definedLabels, extraBibItems, extraIncludedFigs);
  }

  const auxParsed = parseAuxDefinedLabels(input.auxTexts || []);
  const auxDefinedLabels = new Set<string>(auxParsed.labels);
  if (input.auxLabels) {
    if (input.auxLabels instanceof Set) {
      for (const k of input.auxLabels) if (k) auxDefinedLabels.add(k);
    } else {
      for (const k of input.auxLabels.keys()) if (k) auxDefinedLabels.add(k);
    }
  }

  let cjkChars = 0;
  let englishWords = 0;
  let equations = 0;
  let theorems = 0;
  let figures = 0;
  let tables = 0;
  const refUsages: { cmd: string; key: string; line: number }[] = [];
  const citeUsages: { key: string; line: number }[] = [];
  const includedFigs: { raw: string; line: number }[] = [];
  const graphicsPaths = [''];
  let graphicsPathLine = 1;
  let beginDocLine = 1;
  const envStack: { name: string; line: number }[] = [];
  let inBody = !hasActiveBeginDocument(lines);
  let literalEnv: string | null = null;
  let inTikzEnv = 0;
  let inDisplayMathEnv = 0;
  let inBracketMath = false;
  let inDoubleDollar = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const ln = idx + 1;
    const lineOff = lineOffsets[idx];
    const { rawCode, code, comment } = scanLineCodeAndComment(lines[idx]);

    if (literalEnv) {
      if (new RegExp(`\\\\end\\s*\\{\\s*${literalEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(lines[idx])) {
        literalEnv = null;
      }
      continue;
    }

    if (comment) {
      const tm = /^\s*(?:\[\s*)?(TODO|FIXME|NOTE|XXX|HACK)\b(?:\s*\])?[:\s-]*(.*)$/i.exec(comment);
      if (tm) {
        const tag = tm[1].toUpperCase() as PreflightTodo['tag'];
        const detailText = (tm[2] || '').trim() || tag;
        todos.push({ tag, line: ln, text: detailText });
        if (ACTIONABLE_DRAFT_TAGS.has(tag)) {
          push({
            severity: 'warning',
            category: 'draft',
            line: ln,
            title: L(`草稿标记 ${tag}`, `Draft marker ${tag}`),
            detail: detailText.slice(0, 96),
          });
        }
      }
    }

    if (!inBody) {
      const gp = /\\graphicspath\{((?:\{[^}]+\}\s*)+)\}/.exec(code);
      if (gp) {
        graphicsPathLine = ln;
        for (const sm of gp[1].matchAll(/\{([^}]+)\}/g)) {
          const gpVal = sm[1].trim();
          if (isAbsoluteLocalPath(gpVal)) {
            push({
              severity: 'error',
              category: 'figure',
              line: ln,
              title: L(`绝对图片目录：${gpVal}`, `Absolute graphicspath: ${gpVal}`),
              detail: L('投稿前请改为相对路径以免 arXiv 编译失败', 'Use a relative path for arXiv uploads'),
            });
          }
          graphicsPaths.push(gpVal.replace(/\\/g, '/'));
        }
      }
      if (/\\begin\{document\}/.test(code)) {
        inBody = true;
        beginDocLine = ln;
      }
      continue;
    }

    const hasBs = code.includes('\\');
    if (hasBs && (code.includes('\\begin') || code.includes('\\end'))) {
      for (const em of code.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
        const kind = em[1];
        const name = em[2].trim();
        const base = name.replace(/\*$/, '').toLowerCase();
        if (kind === 'begin') {
          if (LITERAL_ENVS.has(name)) { literalEnv = name; break; }
          if (name !== 'document') envStack.push({ name, line: ln });
          if (DISPLAY_MATH_ENVS.has(name)) { equations++; inDisplayMathEnv++; }
          else if (base === 'tikzpicture' || base === 'axis' || base === 'pgfpicture') inTikzEnv++;
          else if (THEOREM_ENVS.has(base)) theorems++;
          else if (base === 'figure') figures++;
          else if (base === 'table') tables++;
        } else {
          if (name === 'document') { inBody = false; continue; }
          if (DISPLAY_MATH_ENVS.has(name)) inDisplayMathEnv = Math.max(0, inDisplayMathEnv - 1);
          else if (base === 'tikzpicture' || base === 'axis' || base === 'pgfpicture') inTikzEnv = Math.max(0, inTikzEnv - 1);
          let mi = -1;
          for (let s = envStack.length - 1; s >= 0; s--) if (envStack[s].name === name) { mi = s; break; }
          if (mi === -1) {
            push({ severity: 'error', category: 'env', line: ln, title: L(`多余的 \\end{${name}}`, `Extra \\end{${name}}`), detail: L(`未找到对应的 \\begin{${name}}`, `No matching \\begin{${name}}`) });
          } else {
            while (envStack.length - 1 > mi) {
              const u = envStack.pop()!;
              push({ severity: 'error', category: 'env', line: u.line, title: L(`未闭合的 \\begin{${u.name}}`, `Unclosed \\begin{${u.name}}`), detail: L(`在第 ${ln} 行闭合 ${name} 前未闭合`, `Not closed before \\end{${name}} on line ${ln}`) });
            }
            envStack.pop();
          }
        }
      }
      if (literalEnv) continue;
    }

    // Labels, refs, citations, figures (guarded by fast substring checks)
    if (hasBs) {
      if (code.includes('\\label{')) {
        for (const m of code.matchAll(/\\label\{([^}]+)\}/g)) if (m[1].trim()) definedLabels.set(m[1].trim(), ln);
      }
      if (code.includes('ref')) {
        for (const m of code.matchAll(/\\(ref|eqref|pageref|autoref|cref|Cref|cpageref|Cpageref|namecref|labelcref|vref)\*?\{([^}]+)\}/g)) {
          const cmd = `\\${m[1]}`;
          for (const k of m[2].split(',').map((s) => s.trim()).filter(Boolean)) refUsages.push({ cmd, key: k, line: ln });
        }
        if (code.includes('refrange')) {
          for (const m of code.matchAll(/\\([cC]refrange)\*?\{([^}]+)\}\{([^}]+)\}/g)) {
            const cmd = `\\${m[1]}`;
            if (m[2].trim()) refUsages.push({ cmd, key: m[2].trim(), line: ln });
            if (m[3].trim()) refUsages.push({ cmd, key: m[3].trim(), line: ln });
          }
        }
      }
      if (code.includes('\\bibitem')) {
        for (const m of code.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) if (m[1].trim()) extraBibItems.add(m[1].trim());
      }
      if (code.includes('cite')) {
        for (const m of code.matchAll(/\\(?:cite|citet|citep|citeauthor|citeyear|citealp|citealt|parencite|textcite|autocite|footcite|fullcite|nocite)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)) {
          for (const k of m[1].split(',').map((s) => s.trim()).filter((s) => Boolean(s) && s !== '*')) {
            citeUsages.push({ key: k, line: ln });
          }
        }
      }
      if (code.includes('\\includegraphics')) {
        for (const m of code.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
          includedFigs.push({ raw: m[1].trim(), line: ln });
        }
      }

      // Draft leftovers in active TeX source: \todo, \fxnote, \textcolor{red}, {\color{red}...}
      if (code.includes('\\todo') || code.includes('\\TODO') || code.includes('\\fixme') || code.includes('\\FIXME') || code.includes('\\fx')) {
        for (const m of code.matchAll(/\\(todo|TODO|fixme|FIXME|fxnote|fxwarning|fxerror)(?:\[[^\]]*\])?(?:\{([^}]*)\})?/g)) {
          const snippet = (m[2] || '').trim();
          push({
            severity: 'warning',
            category: 'draft',
            line: ln,
            title: L(`未清理的 \\${m[1]} 批注`, `Draft macro \\${m[1]}`),
            detail: snippet ? snippet.slice(0, 96) : L('投稿前请移除草稿批注命令', 'Remove draft macro before submission'),
          });
        }
      }
      if (inTikzEnv === 0 && code.includes('color')) {
        for (const m of code.matchAll(/\\textcolor(?:\[[^\]]*\])?\{\s*(red|darkred|crimson|brickred)\s*\}(?:\{([^}]*)\})?/gi)) {
          const snippet = (m[2] || '').trim();
          push({
            severity: 'warning',
            category: 'draft',
            line: ln,
            title: L(`红色审阅批注 \\textcolor{${m[1]}}`, `Red review markup \\textcolor{${m[1]}}`),
            detail: snippet ? snippet.slice(0, 96) : L('投稿前请确认并清除修订标红', 'Resolve red review highlight before submission'),
          });
        }
        for (const m of code.matchAll(/\\color(?:\[[^\]]*\])?\{\s*(red|darkred|crimson|brickred)\s*\}/gi)) {
          push({
            severity: 'warning',
            category: 'draft',
            line: ln,
            title: L(`红色审阅标记 \\color{${m[1]}}`, `Red review markup \\color{${m[1]}}`),
            detail: L('投稿前请确认并清除修订标红', 'Resolve red color switch before submission'),
          });
        }
      }
    }

    const mathRanges: { start: number; end: number }[] = [];
    if (inDisplayMathEnv > 0) mathRanges.push({ start: 0, end: code.length });
    else if (inBracketMath || inDoubleDollar || code.includes('$') || (hasBs && (code.includes('\\[') || code.includes('\\(')))) {
      let cur = 0;
      let ms = (inBracketMath || inDoubleDollar) ? 0 : -1;
      while (cur < code.length) {
        if (code[cur] === '\\' && cur + 1 < code.length) {
          const n = code[cur + 1];
          if (n === '[' && !inBracketMath && !inDoubleDollar && ms < 0) { equations++; inBracketMath = true; ms = cur + 2; }
          else if (n === ']' && inBracketMath) { mathRanges.push({ start: Math.max(0, ms), end: cur }); inBracketMath = false; ms = -1; }
          else if (n === '(' && ms < 0) ms = cur + 2;
          else if (n === ')' && ms >= 0 && !inBracketMath && !inDoubleDollar) { mathRanges.push({ start: ms, end: cur }); ms = -1; }
          cur += 2;
          continue;
        }
        if (code[cur] === '$' && !isEscaped(code, cur)) {
          if (code[cur + 1] === '$') {
            if (!inDoubleDollar && ms < 0) { equations++; inDoubleDollar = true; ms = cur + 2; }
            else if (inDoubleDollar) { mathRanges.push({ start: Math.max(0, ms), end: cur }); inDoubleDollar = false; ms = -1; }
            cur += 2;
            continue;
          }
          if (ms < 0) ms = cur + 1;
          else if (!inBracketMath && !inDoubleDollar) { mathRanges.push({ start: ms, end: cur }); ms = -1; }
        }
        cur++;
      }
      if (ms >= 0) mathRanges.push({ start: ms, end: code.length });
    }

    for (const mr of mathRanges) {
      if (mr.end <= mr.start) continue;
      const masked = stripTexTextCommands(code.slice(mr.start, mr.end));
      BARE_OP_RE.lastIndex = 0;
      let om: RegExpExecArray | null;
      while ((om = BARE_OP_RE.exec(masked)) !== null) {
        const op = om[1];
        const from = lineOff + mr.start + om.index;
        push({
          severity: 'warning',
          category: 'math',
          line: ln,
          title: L(`算子未转义：${op}`, `Unescaped operator: ${op}`),
          detail: L(`建议写作 \\${op}`, `Use \\${op}`),
          fix: { label: L(`改为 \\${op}`, `Use \\${op}`), from, to: from + op.length, replacement: `\\${op}`, expectedOriginal: op },
        });
      }
      if (CJK_RE.test(masked)) {
        const sample = masked.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/)?.[0] || L('中文', 'CJK');
        push({ severity: 'warning', category: 'math', line: ln, title: L(`公式内裸中文：${sample}`, `Bare CJK text in math: ${sample}`), detail: L(`建议包裹为 \\text{${sample}}`, `Wrap with \\text{${sample}}`) });
      }
    }

    let prose = code;
    if (mathRanges.length > 0) {
      let out = '';
      let pos = 0;
      for (const mr of mathRanges) {
        const s = Math.max(0, mr.start - 1);
        const e = Math.min(code.length, mr.end + 1);
        if (s > pos) out += code.slice(pos, s);
        if (e > pos) {
          const padStart = Math.max(pos, s);
          out += ' '.repeat(e - padStart);
          pos = e;
        }
      }
      if (pos < code.length) out += code.slice(pos);
      prose = out;
    }

    // Visible TODO:/FIXME: left in prose text (not comments)
    if (prose.includes('TODO') || prose.includes('FIXME')) {
      const bareDraftM = /(?<![\\a-zA-Z])(TODO|FIXME)\s*[:：]\s*(.*)$/.exec(prose);
      if (bareDraftM) {
        push({
          severity: 'warning',
          category: 'draft',
          line: ln,
          title: L(`正文残留 ${bareDraftM[1]}:`, `Visible ${bareDraftM[1]}: in body`),
          detail: (bareDraftM[2] || '').trim().slice(0, 96) || L('投稿前请清理正文草稿标记', 'Remove visible draft marker from body'),
        });
      }
    }

    if (inTikzEnv === 0 && prose.includes('"') && !/\\(?:url|href|path|verb|lstinline|tikz|draw|node)\b/.test(code)) {
      for (const qm of prose.matchAll(/(?<![\\=])"([^"\n\\]{1,120})"/g)) {
        const qsIdx = qm.index!;
        const qeIdx = qsIdx + qm[0].length;
        if (mathRanges.some((mr) => qsIdx <= mr.end && qeIdx >= mr.start)) continue;
        const orig = rawCode.slice(qsIdx, qeIdx);
        if (orig.length < 2 || orig[0] !== '"' || orig[orig.length - 1] !== '"') continue;
        const inner = orig.slice(1, -1);
        if (inner.includes('$') || inner.includes('\\')) continue;
        push({
          severity: 'warning',
          category: 'typography',
          line: ln,
          title: L(`直引号 "${inner.slice(0, 28)}"`, `Straight quotes "${inner.slice(0, 28)}"`),
          detail: L(`建议使用 \`\`...''`, `Use \`\`...''`),
          fix: { label: L(`改为 \`\`...''`, `Use \`\`...''`), from: lineOff + qsIdx, to: lineOff + qeIdx, replacement: `\`\`${inner}''`, expectedOriginal: orig },
        });
      }
    }

    let stripped = prose;
    if (stripped.includes('\\')) {
      stripped = stripped
        .replace(/\\(?:begin|end|label|ref|eqref|cite\w*|usepackage|documentclass|includegraphics|bibliography\w*|input|include)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, ' ')
        .replace(/\\[a-zA-Z]+\*?/g, ' ');
    }
    if (/[{}[\]~\\]/.test(stripped)) stripped = stripped.replace(/[{}[\]~\\]/g, ' ');
    if (CJK_RE.test(stripped)) {
      cjkChars += (stripped.match(CJK_GLOBAL_RE) || []).length;
      stripped = stripped.replace(CJK_GLOBAL_RE, ' ');
    }
    englishWords += (stripped.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) || []).length;
  }

  for (const u of envStack) {
    push({ severity: 'error', category: 'env', line: u.line, title: L(`未闭合的 \\begin{${u.name}}`, `Unclosed \\begin{${u.name}}`), detail: L('至文末未闭合', 'Still open at end of document') });
  }

  // (a) Unresolved \ref/\eqref/\cref against document \label and/or .aux
  const usedLabels = new Set<string>();
  for (const r of refUsages) {
    usedLabels.add(r.key);
    if (!definedLabels.has(r.key) && !auxDefinedLabels.has(r.key)) {
      push({
        severity: 'error',
        category: 'ref',
        line: r.line,
        title: L(`未定义引用 ${r.cmd}{${r.key}}`, `Undefined reference ${r.cmd}{${r.key}}`),
        detail: L(`未找到 \\label{${r.key}}`, `\\label{${r.key}} not found`),
      });
    }
  }
  for (const [k, ln] of definedLabels) {
    if (ln > 0 && !usedLabels.has(k)) {
      push({ severity: 'info', category: 'ref', line: ln, title: L(`未使用的标签 \\label{${k}}`, `Unused label \\label{${k}}`), detail: L('未被引用', 'Never referenced') });
    }
  }

  // (a) Unresolved \cite keys against parsed .bib keys & \bibitem
  const parsedBibKeys = parseBibKeys(input.bibSources || []);
  const allBibKeys = new Set<string>([...(input.bibKeys || []), ...parsedBibKeys, ...extraBibItems]);
  const uniqueCited = new Set<string>();
  const canCheckCites = Boolean(input.hasBibFile) || Boolean(input.bibSources?.length) || allBibKeys.size > 0;
  for (const c of citeUsages) {
    uniqueCited.add(c.key);
    if (canCheckCites && !allBibKeys.has(c.key)) {
      push({
        severity: 'error',
        category: 'cite',
        line: c.line,
        title: L(`未定义文献 \\cite{${c.key}}`, `Undefined citation \\cite{${c.key}}`),
        detail: L(`文献库中未找到 "${c.key}"`, `"${c.key}" not found in bibliography`),
      });
    }
  }

  // (b) Compile log hazards: Overfull \hbox (> 10pt) & Missing character warnings
  if (input.compileLog) {
    const threshold = input.overfullPtThreshold ?? 10;
    for (const h of parseCompileLogHazards(input.compileLog, threshold, lines)) {
      if (h.kind === 'overfull-hbox') {
        const ptStr = (h.pt ?? 0).toFixed(1);
        const span = h.endLine && h.endLine > h.line
          ? L(`第 ${h.line}–${h.endLine} 行溢出页边距`, `Overflows margin at lines ${h.line}–${h.endLine}`)
          : L(`第 ${h.line} 行溢出页边距`, `Overflows margin at line ${h.line}`);
        push({
          severity: 'warning',
          category: 'log',
          line: h.line,
          title: L(`行溢出 Overfull \\hbox (+${ptStr} pt)`, `Overfull \\hbox (+${ptStr} pt)`),
          detail: span,
        });
      } else if (h.kind === 'missing-char') {
        const cpTag = h.codepoint ? ` (${h.codepoint})` : '';
        push({
          severity: 'warning',
          category: 'log',
          line: h.line,
          title: L(`字体缺字：${h.char}${cpTag}`, `Missing character: ${h.char}${cpTag}`),
          detail: L(`字体 ${h.font || 'unknown'} 不含该字形`, `Not present in font ${h.font || 'unknown'}`),
        });
      }
    }
  }

  // (d) Absolute local image paths (always checked) + missing & unreferenced figures in figures/
  const absIncSet = new Set<string>();
  for (const inc of includedFigs) {
    if (isAbsoluteLocalPath(inc.raw)) {
      absIncSet.add(`${inc.line}:${inc.raw}`);
      push({
        severity: 'error',
        category: 'figure',
        line: inc.line,
        title: L(`绝对图片路径：${inc.raw}`, `Absolute image path: ${inc.raw}`),
        detail: L('请改用项目相对路径以适配 arXiv 上传', 'Use a project-relative path for arXiv uploads'),
      });
    }
  }

  if (input.projectFigures) {
    const canon = input.projectFigures.map(normFig);
    const exact = new Set(canon);
    const stems = new Set(canon.map(stripExt));
    const matched = new Set<string>();

    const recordFigMatch = (rawPath: string): boolean => {
      const rn = normFig(rawPath);
      for (const gp of graphicsPaths) {
        const pref = gp ? (gp.endsWith('/') ? gp : `${gp}/`).replace(/^\.\//, '').toLowerCase() : '';
        const cand = `${pref}${rn}`;
        const cs = stripExt(cand);
        if (exact.has(cand) || stems.has(cs)) {
          matched.add(cand);
          matched.add(cs);
          return true;
        }
      }
      return false;
    };

    for (const inc of includedFigs) {
      if (absIncSet.has(`${inc.line}:${inc.raw}`)) continue;
      const found = recordFigMatch(inc.raw);
      if (!found && !inc.raw.includes('\\')) {
        push({
          severity: 'error',
          category: 'figure',
          line: inc.line,
          title: L(`缺失图片：${inc.raw}`, `Missing figure: ${inc.raw}`),
          detail: L('未在项目目录中找到', 'Not found in project directory'),
        });
      }
    }
    for (const extraRaw of extraIncludedFigs) {
      if (!isAbsoluteLocalPath(extraRaw)) recordFigMatch(extraRaw);
    }

    const fallbackFigLine = Math.max(1, graphicsPathLine > 1 ? graphicsPathLine : beginDocLine);
    for (const f of canon) {
      if (!f.startsWith('figures/')) continue;
      const base = f.slice(8);
      if (!matched.has(f) && !matched.has(stripExt(f)) && !matched.has(base) && !matched.has(stripExt(base))) {
        push({
          severity: 'warning',
          category: 'figure',
          line: fallbackFigLine,
          title: L(`未引用图片：${f}`, `Unreferenced figure: ${f}`),
          detail: L('位于 figures/ 但未被引用，上传 arXiv 前建议清理', 'In figures/ but unreferenced — clean up before arXiv upload'),
        });
      }
    }
  }

  const rank: Record<PreflightSeverity, number> = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line);
  return {
    stats: {
      cjkChars,
      englishWords,
      totalWords: cjkChars + englishWords,
      equations,
      theorems,
      figures,
      tables,
      labels: definedLabels.size,
      refs: refUsages.length,
      citations: uniqueCited.size,
    },
    issues,
    todos,
    elapsedMs: typeof performance !== 'undefined' ? Math.round((performance.now() - t0) * 10) / 10 : 0,
  };
}
