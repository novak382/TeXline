import type { Diagnostic } from '../bridge/nativeBridge';
import type { Lang } from './i18n';
import { escHtml } from './dom';

export interface TranslatedDiagnostic {
  code: string;
  title: string;
  hint: string;
  rawMessage: string;
  line: number;
  file: string;
  matched: boolean;
}

interface TranslatorRule {
  code: string;
  pattern: RegExp;
  translate: (match: RegExpExecArray, lang: Lang, raw: string) => { title: string; hint: string };
}

function stripZhPeriods(text: string, lang: Lang): string {
  return lang === 'zh' ? text.replace(/。+/g, '') : text;
}

function compactText(text: string, maxLen = 140): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export const LATEX_ERROR_RULES: readonly TranslatorRule[] = [
  {
    code: 'undefined-control-sequence',
    pattern: /Undefined control sequence(?:\.?\s*(?:.*?\\([A-Za-z@]+)))?/i,
    translate: (m, lang) => {
      const cmd = m[1] ? `\\${m[1]}` : '';
      return lang === 'en'
        ? {
            title: cmd ? `Undefined control sequence ${cmd}` : 'Undefined control sequence',
            hint: 'Check macro spelling or load the required \\usepackage in the preamble',
          }
        : {
            title: cmd ? `未定义的命令 ${cmd}` : '未定义的命令',
            hint: '检查命令拼写，或在导言区补齐对应的 \\usepackage',
          };
    },
  },
  {
    code: 'missing-dollar',
    pattern: /Missing \$ inserted/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Missing $ inserted',
            hint: 'Math symbol, _, or ^ used outside math mode — wrap with $…$',
          }
        : {
            title: '缺少数学定界符 $',
            hint: '正文中出现未包裹的数学符号或 _ / ^，请用 $…$ 包裹',
          },
  },
  {
    code: 'runaway-argument',
    pattern: /Runaway argument\??/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Runaway argument',
            hint: 'Missing closing brace } or unexpected paragraph break inside an argument',
          }
        : {
            title: '参数未闭合',
            hint: '命令参数缺少右花括号 }，或意外跨越空行分段',
          },
  },
  {
    code: 'env-mismatch',
    pattern: /\\begin\{([^}]+)\}(?:\s+on input line \d+)?\s+ended by \\end\{([^}]+)\}/i,
    translate: (m, lang) => {
      const b = m[1]?.trim() || '…';
      const e = m[2]?.trim() || '…';
      return lang === 'en'
        ? {
            title: 'Mismatched \\begin / \\end',
            hint: `\\begin{${b}} closed by \\end{${e}} — match both environment names`,
          }
        : {
            title: '环境首尾不匹配',
            hint: `\\begin{${b}} 与 \\end{${e}} 名称不一致，请核对成对标签`,
          };
    },
  },
  {
    code: 'file-not-found',
    pattern: /File\s+[`'"]([^`'"]+)[`'"]\s+not found/i,
    translate: (m, lang) => {
      const file = m[1]?.trim() || '';
      return lang === 'en'
        ? {
            title: 'File or package not found',
            hint: file
              ? `Could not locate ${file} — verify relative path or TeX package`
              : 'Verify the referenced file path or TeX package installation',
          }
        : {
            title: '找不到文件或宏包',
            hint: file
              ? `未找到 ${file}，请核实相对路径或本地宏包安装`
              : '请核实引用的相对路径或本地宏包安装',
          };
    },
  },
  {
    code: 'extra-alignment-tab',
    pattern: /Extra alignment tab has been changed to \\cr/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Extra alignment tab (&)',
            hint: 'More & separators than declared columns, or missing \\\\ on previous row',
          }
        : {
            title: '表格列数超出声明',
            hint: '本行 & 数量超过列格式定义，或上一行末尾漏写 \\\\',
          },
  },
  {
    code: 'misplaced-noalign',
    pattern: /Misplaced \\noalign/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Misplaced \\noalign',
            hint: 'Table rule (\\hline / \\toprule) must follow \\\\ or start a new row',
          }
        : {
            title: '表线命令位置不当',
            hint: '\\hline 或 \\toprule 前缺少换行 \\\\，或未置于表格行首',
          },
  },
  {
    code: 'missing-brace',
    pattern: /Missing \} inserted|Extra \}|Too many \}'s|Missing \{ inserted/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Unbalanced braces',
            hint: 'Missing or extra { or } on or just above this line',
          }
        : {
            title: '花括号未配对',
            hint: '本行或上方缺少配对的 { 或 }',
          },
  },
  {
    code: 'package-error',
    pattern: /Package\s+([A-Za-z0-9_.-]+)\s+Error:\s*(.*)/i,
    translate: (m, lang) => {
      const pkg = m[1]?.trim() || 'package';
      const detail = compactText((m[2] || '').replace(/\.$/, ''), 96);
      return lang === 'en'
        ? {
            title: `Package ${pkg} error`,
            hint: detail || `Check ${pkg} package options and syntax`,
          }
        : {
            title: `宏包 ${pkg} 报错`,
            hint: detail ? stripZhPeriods(detail, lang) : `检查 ${pkg} 宏包选项与调用语法`,
          };
    },
  },
  {
    code: 'double-script',
    pattern: /Double (superscript|subscript)/i,
    translate: (m, lang) => {
      const isSup = (m[1] || '').toLowerCase() === 'superscript';
      return lang === 'en'
        ? {
            title: isSup ? 'Double superscript' : 'Double subscript',
            hint: 'Group stacked scripts with braces, e.g. a^{b^c} or x_{i_1}',
          }
        : {
            title: isSup ? '重复上标' : '重复下标',
            hint: '连续使用多个 ^ 或 _，请用花括号分组如 a^{b^c}',
          };
    },
  },
  {
    code: 'emergency-stop',
    pattern: /Emergency stop|Fatal error occurred/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Emergency stop',
            hint: 'Fatal syntax error or missing \\end{document} — inspect the first error',
          }
        : {
            title: '编译中止',
            hint: '发生致命语法错误或缺少 \\end{document}，请优先排查首条报错',
          },
  },
  {
    code: 'env-undefined',
    pattern: /Environment\s+([^\s]+)\s+undefined/i,
    translate: (m, lang) => {
      const env = m[1]?.trim() || '';
      return lang === 'en'
        ? {
            title: env ? `Undefined environment ${env}` : 'Undefined environment',
            hint: 'Check \\newtheorem declarations or load amsmath / amsthm',
          }
        : {
            title: env ? `未定义的环境 ${env}` : '环境未定义',
            hint: '核实导言区 \\newtheorem 定义或 amsmath / amsthm 宏包',
          };
    },
  },
  {
    code: 'missing-begin-document',
    pattern: /Missing \\begin\{document\}/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Missing \\begin{document}',
            hint: 'Stray text appeared in the preamble or \\begin{document} is missing',
          }
        : {
            title: '导言区出现正文内容',
            hint: '导言区误入普通文本，或漏写 \\begin{document}',
          },
  },
  {
    code: 'missing-item',
    pattern: /Something's wrong--perhaps a missing \\item/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Missing \\item',
            hint: 'List environments such as itemize or enumerate require at least one \\item',
          }
        : {
            title: '列表缺少 \\item',
            hint: 'itemize / enumerate 等列表环境内须以 \\item 开头',
          },
  },
  {
    code: 'math-delimiter-mismatch',
    pattern: /Extra \\right|Missing \\right\. inserted|Missing delimiter|You can't use `\\eqno'/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Unmatched math delimiter',
            hint: 'Pair every \\left with a matching \\right (use \\right. for an invisible delimiter)',
          }
        : {
            title: '数学定界符不配对',
            hint: '检查 \\left 与 \\right 是否成对闭合，空侧请用 \\right.',
          },
  },
  {
    code: 'missing-number',
    pattern: /Missing number, treated as zero|Illegal unit of measure/i,
    translate: (_m, lang) =>
      lang === 'en'
        ? {
            title: 'Missing number or illegal unit',
            hint: 'Expected a numeric value or valid TeX unit (pt, cm, em, \\textwidth)',
          }
        : {
            title: '缺少数值或非法单位',
            hint: '长度或数值参数格式有误，检查 pt / cm / em 等单位',
          },
  },
];

export function translateTexDiagnostic(
  diag: Pick<Diagnostic, 'message' | 'line' | 'file'>,
  lang: Lang,
): TranslatedDiagnostic {
  const rawMessage = compactText(diag.message || '', 240);
  const line = typeof diag.line === 'number' && Number.isFinite(diag.line) ? diag.line : 0;
  const file = diag.file || '';
  for (const rule of LATEX_ERROR_RULES) {
    const match = rule.pattern.exec(rawMessage);
    if (match) {
      const out = rule.translate(match, lang, rawMessage);
      return {
        code: rule.code,
        title: stripZhPeriods(out.title, lang),
        hint: stripZhPeriods(out.hint, lang),
        rawMessage,
        line,
        file,
        matched: true,
      };
    }
  }
  return {
    code: 'generic-error',
    title: lang === 'en' ? 'Compile error' : '编译错误',
    hint: stripZhPeriods(compactText(rawMessage, 110) || (lang === 'en' ? 'Inspect compile log for details' : '查看编译日志定位原因'), lang),
    rawMessage,
    line,
    file,
    matched: false,
  };
}

export function computeErrorContextRange(
  docText: string,
  lineNumber: number,
  radiusLines = 20,
): { from: number; to: number; startLine: number; endLine: number } {
  const lines = docText.split('\n');
  const total = Math.max(1, lines.length);
  const target = lineNumber > 0 ? Math.min(total, Math.max(1, Math.floor(lineNumber))) : 1;
  const startLine = Math.max(1, target - radiusLines);
  const endLine = Math.min(total, target + radiusLines);
  let from = 0;
  for (let i = 0; i < startLine - 1; i++) from += lines[i].length + 1;
  let to = from;
  for (let i = startLine - 1; i < endLine; i++) {
    to += lines[i].length + (i < total - 1 ? 1 : 0);
  }
  return {
    from: Math.max(0, Math.min(docText.length, from)),
    to: Math.max(0, Math.min(docText.length, to)),
    startLine,
    endLine,
  };
}

export function buildDiagQuickFixPrompt(
  diag: Diagnostic,
  translated: TranslatedDiagnostic,
  lang: Lang,
  range?: { startLine: number; endLine: number },
): string {
  const lineTag = diag.line > 0 ? (lang === 'en' ? `line ${diag.line}` : `第 ${diag.line} 行`) : (lang === 'en' ? 'current document' : '当前文档');
  const spanTag = range
    ? (lang === 'en' ? ` (context lines ${range.startLine}–${range.endLine})` : `（上下文第 ${range.startLine}–${range.endLine} 行）`)
    : '';
  if (lang === 'en') {
    return `Fix the LaTeX compile error at ${lineTag}${spanTag}: "${diag.message}" (${translated.title}). Return the minimal verbatim texline-edits patch without altering unrelated equations, labels, or prose.`;
  }
  return `请修复${lineTag}${spanTag}的 LaTeX 编译错误：「${diag.message}」（${translated.title}），以最小精确 texline-edits 补丁返回修订，不要改动无关公式、标签或正文`;
}

export interface DiagQuickFixHost {
  getLang: () => Lang;
  isFocusMode: () => boolean;
  canUseAiFix: () => boolean;
  onJumpToDiagnostic: (diag: Diagnostic) => void;
  onFixWithAi: (diag: Diagnostic, translated: TranslatedDiagnostic) => void;
  onOpenLog?: () => void;
}

export class DiagQuickFixController {
  private el: HTMLElement;
  private errors: Diagnostic[] = [];
  private activeIdx = 0;
  private visible = false;

  constructor(container: HTMLElement, private host: DiagQuickFixHost) {
    this.el = document.createElement('div');
    this.el.className = 'tl-diag-quickfix';
    this.el.setAttribute('role', 'status');
    this.el.setAttribute('aria-live', 'polite');
    container.appendChild(this.el);

    this.el.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'dismiss') {
        this.hide();
        return;
      }
      if (action === 'prev' && this.errors.length > 1) {
        this.activeIdx = (this.activeIdx - 1 + this.errors.length) % this.errors.length;
        this.render();
        return;
      }
      if (action === 'next' && this.errors.length > 1) {
        this.activeIdx = (this.activeIdx + 1) % this.errors.length;
        this.render();
        return;
      }
      if (action === 'log') {
        this.host.onOpenLog?.();
        return;
      }
      const cur = this.errors[this.activeIdx];
      if (!cur) return;
      if (action === 'jump') {
        this.host.onJumpToDiagnostic(cur);
      } else if (action === 'ai-fix') {
        const translated = translateTexDiagnostic(cur, this.host.getLang());
        this.hide();
        this.host.onFixWithAi(cur, translated);
      }
    });
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public showErrors(diagnostics: Diagnostic[]): void {
    const errs = (diagnostics || []).filter((d) => d.severity === 'error');
    if (!errs.length || this.host.isFocusMode()) {
      this.hide();
      return;
    }
    this.errors = errs;
    const nonFatalIdx = errs.findIndex((d) => !/Emergency stop|Fatal error occurred/i.test(d.message || ''));
    this.activeIdx = nonFatalIdx >= 0 ? nonFatalIdx : 0;
    this.visible = true;
    this.render();
    this.el.classList.add('visible');
  }

  public hide(): void {
    this.visible = false;
    this.el.classList.remove('visible');
  }

  public setFocusMode(focus: boolean): void {
    if (focus) this.hide();
  }

  public refreshLanguage(): void {
    if (this.visible) this.render();
  }

  public destroy(): void {
    this.hide();
    this.el.remove();
  }

  private render(): void {
    const cur = this.errors[this.activeIdx];
    if (!cur) {
      this.hide();
      return;
    }
    const lang = this.host.getLang();
    const en = lang === 'en';
    const info = translateTexDiagnostic(cur, lang);
    const hasLine = info.line > 0;
    const badge = hasLine
      ? (en ? `Err L${info.line}` : `错误 L${info.line}`)
      : (en ? 'Error' : '编译错误');
    const jumpLabel = en ? 'Jump' : '定位';
    const logLabel = en ? 'Log' : '日志';
    const tooltip = stripZhPeriods(
      info.matched && info.rawMessage ? `${info.hint} — ${info.rawMessage}` : info.hint,
      lang,
    );
    const navHtml = this.errors.length > 1
      ? `<div class="tl-diag-quickfix-nav">
          <button type="button" class="tl-diag-quickfix-icon-btn" data-action="prev" aria-label="${en ? 'Previous error' : '上一个错误'}">‹</button>
          <span class="tl-diag-quickfix-count">${this.activeIdx + 1}/${this.errors.length}</span>
          <button type="button" class="tl-diag-quickfix-icon-btn" data-action="next" aria-label="${en ? 'Next error' : '下一个错误'}">›</button>
        </div>`
      : '';
    const showAi = this.host.canUseAiFix();

    this.el.innerHTML = `
      <span class="tl-diag-quickfix-badge">${escHtml(badge)}</span>
      <span class="tl-diag-quickfix-title" title="${escHtml(tooltip)}">${escHtml(info.title)}</span>
      ${navHtml}
      <span class="tl-diag-quickfix-sep" aria-hidden="true"></span>
      <div class="tl-diag-quickfix-actions">
        ${hasLine ? `<button type="button" class="tl-diag-quickfix-btn" data-action="jump">${escHtml(jumpLabel)}</button>` : ''}
        ${showAi ? `<button type="button" class="tl-diag-quickfix-btn is-primary" data-action="ai-fix">${en ? 'Fix with AI' : 'AI 修复'}</button>` : ''}
        <button type="button" class="tl-diag-quickfix-btn" data-action="log">${escHtml(logLabel)}</button>
        <button type="button" class="tl-diag-quickfix-close" data-action="dismiss" aria-label="${en ? 'Close' : '关闭'}">×</button>
      </div>`;
  }
}
