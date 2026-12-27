import type { LatexAgentContext } from './agentContext';
import type { Lang } from '../../ui/i18n';
import { escHtml } from '../../ui/dom';

export interface VerifiedAgentPatch {
  from: number;
  to: number;
  oldText: string;
  replacement: string;
  note?: string;
}

export interface AgentPatchParseResult {
  patches: VerifiedAgentPatch[];
  rejectedCount: number;
  cleanExplanation: string;
}

export interface AgentHistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AgentSystemPromptOptions {
  uiLang: Lang;
  instruction?: string;
  projectAgentsMd?: string;
}

export interface MiniDiffLine {
  kind: 'del' | 'add';
  text: string;
}

export const MAX_PROJECT_AGENTS_MD_BYTES = 8192;
export const MAX_AGENT_HISTORY_CHARS = 6000;

/**
 * Detects the best conversational reply language from the user's current turn,
 * stripping LaTeX commands and math so `\begin{theorem}` does not mask Chinese prose.
 * Falls back to the active UI language when the input is language-neutral.
 */
export function detectPromptLanguage(instruction: string, uiLang: Lang): Lang {
  const stripped = (instruction || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/\{[a-zA-Z0-9_.:-]+\}/g, ' ');

  const cjkMatches = stripped.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinWords = stripped.match(/[A-Za-z]{2,}/g);
  const latinCount = latinWords ? latinWords.length : 0;

  if (cjkCount >= 2 || (cjkCount === 1 && latinCount <= 2)) return 'zh';
  if (latinCount >= 3 && cjkCount === 0) return 'en';
  return uiLang;
}

/**
 * Sanitizes and caps a project `AGENTS.md` file to `<= 8 KB` UTF-8 bytes
 * on a clean line boundary so prompt budgets stay predictable.
 */
export function sanitizeProjectAgentsMd(raw: string, maxBytes = MAX_PROJECT_AGENTS_MD_BYTES): string {
  const clean = (raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return '';
  const enc = new TextEncoder();
  if (enc.encode(clean).length <= maxBytes) return clean;
  const lines = clean.split('\n');
  let out = '';
  for (const line of lines) {
    const candidate = out ? `${out}\n${line}` : line;
    if (enc.encode(candidate).length > maxBytes) break;
    out = candidate;
  }
  if (!out) {
    // Truncate on complete Unicode code points so surrogate pairs (emoji) and multi-byte UTF-8 are never split.
    let used = 0;
    let built = '';
    for (const ch of clean) {
      const n = enc.encode(ch).length;
      if (used + n > maxBytes) break;
      built += ch;
      used += n;
    }
    return built.trim();
  }
  return out.trim();
}

export function buildDefaultProjectAgentsMdTemplate(fileName: string, lang: Lang): string {
  const cleanFile = (fileName || 'main.tex').trim() || 'main.tex';
  if (lang === 'en') {
    return [
      '# Project AGENTS.md',
      '',
      '## Manuscript Overview',
      `- Entry file: \`${cleanFile}\``,
      '- Editor: TeXline (local-first LaTeX workspace; build artifacts and SyncTeX stay isolated in `.texline-cache`)',
      '',
      '## Writing & Mathematical Conventions',
      '- Preserve custom preamble macros, operator names, and theorem environments unless asked to refactor them.',
      '- Keep all `\\label`, `\\ref`, `\\eqref`, `\\cref`, and `\\cite` keys intact; never fabricate references or numerical results.',
      '- Maintain restrained, precise academic prose matching the existing tone of the paper.',
      '',
      '## Collaboration & Review Rules',
      '- Propose minimal, targeted edits via `texline-edits` blocks so every change passes through TeXline Track Changes.',
      '- Never overwrite `.tex` files silently; explain non-trivial mathematical or structural adjustments briefly.',
      '',
    ].join('\n');
  }
  return [
    '# 项目协作规范 (AGENTS.md)',
    '',
    '## 稿件概况',
    `- 主入口文件：\`${cleanFile}\``,
    '- 编辑器环境：TeXline（本地优先 LaTeX 工作区，编译中间产物与 SyncTeX 隔离在 `.texline-cache`）',
    '',
    '## 数学与排版约定',
    '- 保持导言区自定义宏、算子定义与定理环境一致，未经要求不擅自改动符号记法',
    '- 严禁篡改既有 `\\label`、`\\ref`、`\\eqref`、`\\cref` 与 `\\cite` 键值，不编造参考文献或实验数据',
    '- 行文保持克制、准确，符合目标期刊或会议的学术语体',
    '',
    '## 改稿与审阅纪律',
    '- 涉及修改正文或公式时，以最小精确 `texline-edits` 补丁返回，由作者在 TeXline 审阅队列中逐条确认',
    '- 绝不静默覆盖 `.tex` 原稿；如发现推导漏洞或编译报错，先说明原因再给出局部修复建议',
    '',
  ].join('\n');
}

export function buildAgentSystemPrompt(optsOrLang: Lang | AgentSystemPromptOptions): string {
  const opts: AgentSystemPromptOptions = typeof optsOrLang === 'string'
    ? { uiLang: optsOrLang }
    : optsOrLang;
  const replyLang = detectPromptLanguage(opts.instruction || '', opts.uiLang);
  const replyLangInstruction = replyLang === 'en'
    ? 'Reply in clear, concise, restrained English (matching the user prompt language).'
    : 'Reply in clear, natural, concise Simplified Chinese (matching the user prompt language).';

  const sections = [
    'You are an academic LaTeX collaborator built directly into TeXline, a local-first desktop LaTeX editor.',
    'TeXline environment context:',
    '- Compilation runs locally via pdflatex/xelatex/lualatex/latexmk with intermediates and SyncTeX isolated in `.texline-cache`.',
    '- TeXline automatically parses `.aux` labels, `.bib` entries, and compiler diagnostics, and routes every proposed edit through its Track Changes review queue with one-step undo.',
    'Language policy:',
    `- ${replyLangInstruction}`,
    '- Keep conversation language strictly separate from manuscript prose language: preserve the language of the LaTeX manuscript inside proposed edits unless the user explicitly asks to translate it.',
    'Academic LaTeX discipline:',
    '- Never silently alter mathematical meaning, quantifiers, indices, theorem hypotheses, custom preamble macros, `\\label`/`\\ref`/`\\eqref`/`\\cref`, or `\\cite` keys unless explicitly requested.',
    '- Never fabricate citations, proofs, or numerical metrics. Flag ambiguity or missing assumptions directly.',
    '- When proposing manuscript edits, include ONE fenced JSON block tagged ```texline-edits with exact verbatim substrings from the active excerpt:',
    '```texline-edits\n{"edits":[{"old":"exact existing text","replacement":"proposed replacement","note":"brief reason"}]}\n```',
    'Patch rules: (1) Every "old" string MUST appear verbatim and uniquely inside the provided excerpt. (2) Keep edits minimal and localized. (3) Never claim files were written directly to disk; TeXline sends proposals to Track Changes for explicit human approval.',
  ];

  const cleanAgents = sanitizeProjectAgentsMd(opts.projectAgentsMd || '');
  if (cleanAgents) {
    sections.push('', 'Project AGENTS.md instructions (authoritative for this manuscript):', '```markdown', cleanAgents, '```');
  }

  return sections.join('\n');
}

/**
 * Formats recent multi-turn conversation history within a strict character budget,
 * keeping the most recent turns intact and trimming oldest turns first.
 */
export function formatConversationHistory(
  history: readonly AgentHistoryMessage[],
  maxChars = MAX_AGENT_HISTORY_CHARS,
): string {
  if (!history.length || maxChars <= 0) return '';
  const formatted: string[] = [];
  let used = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const cleanText = (msg.text || '')
      .replace(/```texline-edits[\s\S]*?```/gi, '[proposed texline-edits patch]')
      .trim();
    if (!cleanText) continue;
    const clipped = cleanText.length > 1600 ? `${cleanText.slice(0, 1600)}…` : cleanText;
    const line = `${msg.role === 'user' ? 'User' : 'Assistant'}: ${clipped}`;
    if (formatted.length > 0 && used + line.length + 2 > maxChars) break;
    if (formatted.length === 0 && line.length > maxChars) {
      formatted.push(line.slice(0, maxChars));
      break;
    }
    formatted.push(line);
    used += line.length + 2;
  }

  return formatted.reverse().join('\n\n');
}

export function buildAgentUserPrompt(
  instruction: string,
  ctx: LatexAgentContext,
  history: readonly AgentHistoryMessage[] = [],
): string {
  const histBlock = formatConversationHistory(history);
  return [
    `Active file: ${ctx.fileName}`,
    ctx.preambleMacros ? `Custom macros in preamble:\n\`\`\`latex\n${ctx.preambleMacros}\n\`\`\`` : '',
    ctx.diagnosticsSummary ? `Active LaTeX compiler diagnostics:\n\`\`\`text\n${ctx.diagnosticsSummary}\n\`\`\`` : '',
    histBlock ? `Recent conversation:\n${histBlock}` : '',
    `Active LaTeX excerpt:\n\`\`\`latex\n${ctx.excerpt}\n\`\`\``,
    `User request:\n${instruction}`,
  ].filter(Boolean).join('\n\n');
}

export function extractVerifiedAgentEdits(rawOutput: string, docText: string, scopeFrom: number, scopeTo: number): AgentPatchParseResult {
  const matches = Array.from(rawOutput.matchAll(/```texline-edits\s*([\s\S]*?)```/gi), (m) => m[1].trim());
  const cleanExplanation = rawOutput.replace(/```texline-edits[\s\S]*?```/gi, '').trim();
  if (!matches.length) return { patches: [], rejectedCount: 0, cleanExplanation };
  if (!Number.isSafeInteger(scopeFrom) || !Number.isSafeInteger(scopeTo) || scopeFrom < 0 || scopeTo < scopeFrom || scopeTo > docText.length)
    return { patches: [], rejectedCount: matches.length, cleanExplanation };
  const cf = scopeFrom, slice = docText.slice(cf, scopeTo);
  const patches: VerifiedAgentPatch[] = [], used: { from: number; to: number }[] = [];
  // An interrupted final block must not make the preceding edits look like a
  // complete, independently applicable response.
  let rejectedCount = Math.max(0, (rawOutput.match(/```texline-edits\b/gi)?.length || 0) - matches.length);

  for (const jsonStr of matches) {
    let parsed: any;
    try { parsed = JSON.parse(jsonStr); } catch { rejectedCount++; continue; }
    const edits = Array.isArray(parsed?.edits) ? parsed.edits : Array.isArray(parsed) ? parsed : null;
    if (!edits) { rejectedCount++; continue; }
    for (const raw of edits) {
      if (!raw || typeof raw.old !== 'string' || typeof raw.replacement !== 'string' || !raw.old || raw.old === raw.replacement) { rejectedCount++; continue; }
      if (/[\u0000\uD800-\uDFFF]/u.test(raw.old) || /[\u0000\uD800-\uDFFF]/u.test(raw.replacement)) { rejectedCount++; continue; }
      const first = slice.indexOf(raw.old);
      if (first < 0 || slice.indexOf(raw.old, first + 1) !== -1) { rejectedCount++; continue; }
      const from = cf + first, to = from + raw.old.length;
      if (used.some((r) => from < r.to && to > r.from)) { rejectedCount++; continue; }
      used.push({ from, to });
      patches.push({ from, to, oldText: raw.old, replacement: raw.replacement, note: typeof raw.note === 'string' ? raw.note.slice(0, 140) : undefined });
    }
  }
  return { patches, rejectedCount, cleanExplanation };
}

/**
 * Builds compact line-level `-` / `+` preview lines for a verified edit patch,
 * trimming common leading/trailing unchanged lines and capping total preview height.
 */
export function buildPatchPreviewLines(
  patch: Pick<VerifiedAgentPatch, 'oldText' | 'replacement'>,
  maxLines = 8,
): { lines: MiniDiffLine[]; omitted: number } {
  const oldLines = patch.oldText.replace(/\r\n?/g, '\n').split('\n');
  const newLines = patch.replacement.replace(/\r\n?/g, '\n').split('\n');
  let head = 0;
  while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head]) head++;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= head && newEnd >= head && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }
  const all: MiniDiffLine[] = [];
  for (let i = head; i <= oldEnd; i++) all.push({ kind: 'del', text: oldLines[i] });
  for (let i = head; i <= newEnd; i++) all.push({ kind: 'add', text: newLines[i] });
  if (all.length <= maxLines) return { lines: all, omitted: 0 };
  return { lines: all.slice(0, maxLines), omitted: all.length - maxLines };
}

/**
 * Safe, zero-dependency Markdown + KaTeX HTML renderer for AI assistant responses.
 * Strictly escapes all raw user/model text with `escHtml` before emitting structural tags;
 * math fragments are delegated to a trusted KaTeX renderer (`trust: false`) or safely escaped.
 */
export function renderAgentMarkdownHtml(
  raw: string,
  renderMath?: (tex: string, displayMode: boolean) => string | null,
  copyLabel = 'Copy',
): string {
  const src = (raw || '').replace(/\r\n?/g, '\n').trim();
  if (!src) return '';

  const slots: string[] = [];
  const stash = (html: string): string => {
    const idx = slots.length;
    slots.push(html);
    return `\u0000SLOT${idx}\u0000`;
  };

  // 1. Stash fenced code blocks first so their contents are never parsed as Markdown or math
  let work = src.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, langRaw: string, body: string) => {
    const langTag = (langRaw || '').trim();
    const cleanCode = body.replace(/\n$/, '');
    const codeIdx = slots.length;
    const head = `<div class="ag-code-head"><span class="ag-code-lang">${escHtml(langTag || 'text')}</span><button type="button" class="ag-code-copy" data-copy-code="${codeIdx}">${escHtml(copyLabel)}</button></div>`;
    return stash(`<div class="ag-code-block">${head}<pre class="ag-code-pre"><code data-code-slot="${codeIdx}">${escHtml(cleanCode)}</code></pre></div>`);
  });

  // 2. Stash display math blocks ($$...$$ and \[...\])
  const formatMath = (tex: string, display: boolean): string => {
    const trimmed = tex.trim();
    if (!trimmed) return '';
    const rendered = renderMath ? renderMath(trimmed, display) : null;
    if (rendered) {
      return display
        ? `<div class="ag-math-block">${rendered}</div>`
        : `<span class="ag-math-inline">${rendered}</span>`;
    }
    return display
      ? `<pre class="ag-math-fallback"><code>${escHtml(trimmed)}</code></pre>`
      : `<code class="ag-inline-code">${escHtml(trimmed)}</code>`;
  };

  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => stash(formatMath(tex, true)));
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => stash(formatMath(tex, true)));

  const renderInline = (line: string): string => {
    const inlineSlots: string[] = [];
    const putInline = (html: string) => {
      const i = inlineSlots.length;
      inlineSlots.push(html);
      return `\u0001INL${i}\u0001`;
    };

    // Preserve block slots already inside line
    let s = line.replace(/\u0000SLOT(\d+)\u0000/g, (full) => putInline(full));
    // Inline code spans
    s = s.replace(/`([^`\n]+)`/g, (_m, code: string) => putInline(`<code class="ag-inline-code">${escHtml(code)}</code>`));
    // Inline math \(...\) and $...$
    s = s.replace(/\\\((.+?)\\\)/g, (_m, tex: string) => putInline(formatMath(tex, false)));
    s = s.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_m, pre: string, tex: string) =>
      `${pre}${putInline(formatMath(tex, false))}`);

    // Escape remaining plain text completely before bold/italic transforms
    s = escHtml(s);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    // Restore inline slots
    s = s.replace(/\u0001INL(\d+)\u0001/g, (_m, idxStr: string) => inlineSlots[Number(idxStr)] ?? '');
    return s;
  };

  // 3. Block-level parse: headings, blockquotes, lists, paragraphs, and stashed blocks
  const lines = work.split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const ln = lines[i];
    const trimmed = ln.trim();
    if (!trimmed) { i++; continue; }

    if (/^\u0000SLOT\d+\u0000$/.test(trimmed)) {
      blocks.push(trimmed);
      i++;
      continue;
    }

    const headM = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headM) {
      const lvl = Math.min(3, headM[1].length);
      blocks.push(`<h${lvl + 2} class="ag-md-h ag-md-h${lvl}">${renderInline(headM[2])}</h${lvl + 2}>`);
      i++;
      continue;
    }

    if (trimmed.startsWith('> ')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        qLines.push(renderInline(lines[i].trim().slice(2)));
        i++;
      }
      blocks.push(`<blockquote class="ag-md-quote">${qLines.join('<br>')}</blockquote>`);
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^[-*•]\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ul class="ag-md-list">${items.join('')}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ol class="ag-md-list">${items.join('')}</ol>`);
      continue;
    }

    const pLines: string[] = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !/^\u0000SLOT\d+\u0000$/.test(lines[i].trim())
      && !/^(#{1,3})\s+/.test(lines[i].trim())
      && !lines[i].trim().startsWith('> ')
      && !/^[-*•]\s+/.test(lines[i].trim())
      && !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      pLines.push(renderInline(lines[i]));
      i++;
    }
    if (pLines.length) blocks.push(`<p class="ag-md-p">${pLines.join('<br>')}</p>`);
  }

  return blocks.join('').replace(/\u0000SLOT(\d+)\u0000/g, (_m, idxStr: string) => slots[Number(idxStr)] ?? '');
}
