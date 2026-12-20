import type { Diagnostic } from '../bridge/nativeBridge';
import { type Lang, tr } from './i18n';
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
      return {
        title: cmd ? tr(lang, 'diagFix.undefCmdTitle', { cmd }) : tr(lang, 'diagFix.undefCmdTitleBare'),
        hint: tr(lang, 'diagFix.undefCmdHint'),
      };
    },
  },
  {
    code: 'missing-dollar',
    pattern: /Missing \$ inserted/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.missingDollarTitle'),
      hint: tr(lang, 'diagFix.missingDollarHint'),
    }),
  },
  {
    code: 'runaway-argument',
    pattern: /Runaway argument\??/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.runawayTitle'),
      hint: tr(lang, 'diagFix.runawayHint'),
    }),
  },
  {
    code: 'env-mismatch',
    pattern: /\\begin\{([^}]+)\}(?:\s+on input line \d+)?\s+ended by \\end\{([^}]+)\}/i,
    translate: (m, lang) => ({
      title: tr(lang, 'diagFix.envMismatchTitle'),
      hint: tr(lang, 'diagFix.envMismatchHint', { beginEnv: m[1]?.trim() || '…', endEnv: m[2]?.trim() || '…' }),
    }),
  },
  {
    code: 'file-not-found',
    pattern: /File\s+[`'"]([^`'"]+)[`'"]\s+not found/i,
    translate: (m, lang) => {
      const file = m[1]?.trim() || '';
      return {
        title: tr(lang, 'diagFix.fileNotFoundTitle'),
        hint: file ? tr(lang, 'diagFix.fileNotFoundHintFile', { file }) : tr(lang, 'diagFix.fileNotFoundHintBare'),
      };
    },
  },
  {
    code: 'extra-alignment-tab',
    pattern: /Extra alignment tab has been changed to \\cr/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.extraTabTitle'),
      hint: tr(lang, 'diagFix.extraTabHint'),
    }),
  },
  {
    code: 'misplaced-noalign',
    pattern: /Misplaced \\noalign/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.noalignTitle'),
      hint: tr(lang, 'diagFix.noalignHint'),
    }),
  },
  {
    code: 'missing-brace',
    pattern: /Missing \} inserted|Extra \}|Too many \}'s|Missing \{ inserted/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.bracesTitle'),
      hint: tr(lang, 'diagFix.bracesHint'),
    }),
  },
  {
    code: 'package-error',
    pattern: /Package\s+([A-Za-z0-9_.-]+)\s+Error:\s*(.*)/i,
    translate: (m, lang) => {
      const pkg = m[1]?.trim() || 'package';
      const detail = compactText((m[2] || '').replace(/\.$/, ''), 96);
      return {
        title: tr(lang, 'diagFix.pkgErrTitle', { pkg }),
        hint: detail ? stripZhPeriods(detail, lang) : tr(lang, 'diagFix.pkgErrHint', { pkg }),
      };
    },
  },
  {
    code: 'double-script',
    pattern: /Double (superscript|subscript)/i,
    translate: (m, lang) => {
      const isSup = (m[1] || '').toLowerCase() === 'superscript';
      return {
        title: tr(lang, isSup ? 'diagFix.doubleSupTitle' : 'diagFix.doubleSubTitle'),
        hint: tr(lang, 'diagFix.doubleScriptHint'),
      };
    },
  },
  {
    code: 'emergency-stop',
    pattern: /Emergency stop|Fatal error occurred/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.emergencyTitle'),
      hint: tr(lang, 'diagFix.emergencyHint'),
    }),
  },
  {
    code: 'env-undefined',
    pattern: /Environment\s+([^\s]+)\s+undefined/i,
    translate: (m, lang) => {
      const env = m[1]?.trim() || '';
      return {
        title: env ? tr(lang, 'diagFix.undefEnvTitle', { env }) : tr(lang, 'diagFix.undefEnvTitleBare'),
        hint: tr(lang, 'diagFix.undefEnvHint'),
      };
    },
  },
  {
    code: 'missing-begin-document',
    pattern: /Missing \\begin\{document\}/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.missingBeginDocTitle'),
      hint: tr(lang, 'diagFix.missingBeginDocHint'),
    }),
  },
  {
    code: 'missing-item',
    pattern: /Something's wrong--perhaps a missing \\item/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.missingItemTitle'),
      hint: tr(lang, 'diagFix.missingItemHint'),
    }),
  },
  {
    code: 'math-delimiter-mismatch',
    pattern: /Extra \\right|Missing \\right\. inserted|Missing delimiter|You can't use `\\eqno'/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.mathDelimTitle'),
      hint: tr(lang, 'diagFix.mathDelimHint'),
    }),
  },
  {
    code: 'missing-number',
    pattern: /Missing number, treated as zero|Illegal unit of measure/i,
    translate: (_m, lang) => ({
      title: tr(lang, 'diagFix.missingNumTitle'),
      hint: tr(lang, 'diagFix.missingNumHint'),
    }),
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
    title: tr(lang, 'diagFix.compileError'),
    hint: stripZhPeriods(compactText(rawMessage, 110) || (tr(lang, 'diagFix.inspectCompileLogFor')), lang),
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
  const lineTag = diag.line > 0 ? (tr(lang, 'diagFix.line', { line: diag.line })) : (tr(lang, 'diagFix.currentDocument'));
  const spanTag = range
    ? (tr(lang, 'diagFix.contextLines', { startLine: range.startLine, endLine: range.endLine }))
    : '';
  return tr(lang, 'diagFix.prompt', { lineTag, spanTag, message: diag.message, title: translated.title });
}

export type DeterministicTexFix = {
  labelKey: 'diagFix.fixEnvTo'; labelParams: { env: string };
  from: number; to: number; replacement: string;
};

export function computeDeterministicTexFix(
  docText: string, diag: Pick<Diagnostic, 'line' | 'message'>,
): DeterministicTexFix | null {
  if (!Number.isInteger(diag.line) || diag.line < 1) return null;
  const matches = [...diag.message.matchAll(/\\begin\{([\w*@-]+)\}(?:\s+on input line (\d+))?\s+ended by\s+\\end\{([\w*@-]+)\}/g)];
  if (matches.length !== 1) return null;
  const [, env, inputLine, wrong] = matches[0];
  if (env === wrong || wrong === 'document' || env === 'document') return null;
  const stack: { name: string; line: number }[] = [];
  let candidate: DeterministicTexFix | null = null;
  let line = 0, literal = '';
  for (const row of docText.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (++line > diag.line + 2) break;
    const text = row[0];
    if (literal) {
      if (text.trim() === '\\end{' + literal + '}') literal = '';
      continue;
    }
    // Consume escaped backslashes and percent signs before interpreting commands.
    for (const token of text.matchAll(/\\[\\%]|%|\\verb\*?([^a-zA-Z\s]).*?\1|\\(begin|end)\{([\w*@-]+)\}/g)) {
      if (token[0] === '%') break;
      const name = token[3];
      if (!name) continue;
      if (token[2] === 'begin') {
        if (/^(?:verbatim|lstlisting|minted|comment)\*?$/.test(name)) { literal = name; break; }
        stack.push({ name, line });
      } else {
        const top = stack.pop();
        if (name === wrong && Math.abs(diag.line - line) <= 2) {
          if (candidate || top?.name !== env || (inputLine && Number(inputLine) !== top.line)) return null;
          const from = row.index! + token.index!;
          candidate = { labelKey: 'diagFix.fixEnvTo', labelParams: { env }, from, to: from + token[0].length, replacement: '\\end{' + env + '}' };
        } else if (!candidate && top?.name !== name) return null;
      }
    }
  }
  return candidate;
}

export interface DiagQuickFixHost {
  getLang: () => Lang;
  isFocusMode: () => boolean;
  canUseAiFix: () => boolean;
  onJumpToDiagnostic: (diag: Diagnostic) => void;
  onFixWithAi: (diag: Diagnostic, translated: TranslatedDiagnostic) => void;
  onOpenLog?: () => void;
  getFix?: (diag: Diagnostic) => DeterministicTexFix | null;
  applyFix?: (diag: Diagnostic, fix: DeterministicTexFix) => boolean;
}

export class DiagQuickFixController {
  private el: HTMLElement;
  private errors: Diagnostic[] = [];
  private activeIdx = 0;
  private visible = false;
  private fix: DeterministicTexFix | null = null;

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
      if (action === 'fix' && this.fix) {
        if (this.host.applyFix?.(cur, this.fix)) this.hide();
        else this.render();
      } else if (action === 'jump') {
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
      ? (tr(en ? 'en' : 'zh', 'diagFix.errL', { line: info.line }))
      : (tr(en ? 'en' : 'zh', 'diagFix.error'));
    const jumpLabel = tr(en ? 'en' : 'zh', 'diagFix.jump');
    const logLabel = tr(en ? 'en' : 'zh', 'diagLog');
    const tooltip = stripZhPeriods(
      info.matched && info.rawMessage ? `${info.hint} — ${info.rawMessage}` : info.hint,
      lang,
    );
    const navHtml = this.errors.length > 1
      ? `<div class="tl-diag-quickfix-nav">
          <button type="button" class="tl-diag-quickfix-icon-btn" data-action="prev" aria-label="${tr(en ? 'en' : 'zh', 'diagFix.previousError')}">‹</button>
          <span class="tl-diag-quickfix-count">${this.activeIdx + 1}/${this.errors.length}</span>
          <button type="button" class="tl-diag-quickfix-icon-btn" data-action="next" aria-label="${tr(en ? 'en' : 'zh', 'diagFix.nextError')}">›</button>
        </div>`
      : '';
    const showAi = this.host.canUseAiFix();
    const fix = this.fix = this.host.getFix?.(cur) ?? null;

    this.el.innerHTML = `
      <span class="tl-diag-quickfix-badge">${escHtml(badge)}</span>
      <span class="tl-diag-quickfix-title" title="${escHtml(tooltip)}">${escHtml(info.title)}</span>
      ${navHtml}
      <span class="tl-diag-quickfix-sep" aria-hidden="true"></span>
      <div class="tl-diag-quickfix-actions">
        ${hasLine ? `<button type="button" class="tl-diag-quickfix-btn" data-action="jump">${escHtml(jumpLabel)}</button>` : ''}
        ${fix ? `<button type="button" class="tl-diag-quickfix-btn is-primary" data-action="fix">${escHtml(tr(lang, fix.labelKey, fix.labelParams))}</button>` : ''}
        ${showAi ? `<button type="button" class="tl-diag-quickfix-btn is-primary" data-action="ai-fix">${tr(en ? 'en' : 'zh', 'diagFix.fixWithAi')}</button>` : ''}
        <button type="button" class="tl-diag-quickfix-btn" data-action="log">${escHtml(logLabel)}</button>
        <button type="button" class="tl-diag-quickfix-close" data-action="dismiss" aria-label="${tr(en ? 'en' : 'zh', 'diagClose')}">×</button>
      </div>`;
  }
}
