import { validSourceText } from '../../editor/sourceRanges';
import { createModalShell, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { group, maskTex, spaces } from '../paperMap/texScan';
import { sourceRewrites, type Rewrite } from './sourceRewrite';

interface Title {
  from: number;
  to: number;
  source: string;
  command: string;
  protected: string;
}

// The outline caption is display text. Editing it as raw input would discard
// optional titles, labels, accents, macros or line comments.
export function sectionTitleAt(source: string, lineStart: number): Title | undefined {
  if (lineStart < 0 || (lineStart && source[lineStart - 1] !== '\n')) return;
  const text = maskTex(source);
  const command = /^[ \t]*\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\b\*?/
    .exec(text.slice(lineStart, lineStart + 1024));
  if (!command || source.slice(lineStart, lineStart + command[0].length) !== command[0]) return;
  let at = spaces(text, lineStart + command[0].length);
  if (text[at] === '[') {
    const option = group(text, at, '[');
    if (!option) return;
    at = option.end;
  }
  const arg = group(text, at, '{', 8192);
  if (!arg) return;
  const raw = source.slice(arg.start + 1, arg.end - 1);
  const from = arg.start + 1 + (raw.length - raw.trimStart().length);
  const value = raw.trim();
  if (!value || !validSourceText(value)) return;
  const protectedParts: string[] = [];
  const tokens = /\\([A-Za-z@]+)\*?|\\[^\r\n]|%[^\n]*|[{}$]/g;
  let match;
  while ((match = tokens.exec(value))) {
    const name = match[1];
    if (/^(?:verb|lstinline|mintinline|begin|end|def|catcode|newcommand|detokenize|input|include|write|csname)$/.test(name)) return;
    if (/^(?:label|index|thanks|footnote|[a-zA-Z]*cite[a-zA-Z]*|[a-zA-Z]*ref)$/.test(name)) {
      let pos = spaces(value, tokens.lastIndex);
      for (let i = 0; i < 2 && value[pos] === '['; i++) {
        const opt = group(value, pos, '[');
        if (!opt) return;
        pos = spaces(value, opt.end);
      }
      const held = group(value, pos, '{', 8192, true);
      if (!held) return;
      tokens.lastIndex = held.end;
    }
    protectedParts.push(value.slice(match.index, tokens.lastIndex));
  }
  return { from, to: from + value.length, source: value, command: command[1], protected: JSON.stringify(protectedParts) };
}

export function titleEdits(source: string, start: number, title: Title, value: string) {
  if (title.source !== source.slice(title.from, title.to)) return;
  if (value === title.source) return [];
  if (!value || value !== value.trim() || !validSourceText(value) || value.includes('\r') || value.length > 8192) return;
  const updated = source.slice(0, title.from) + value + source.slice(title.to);
  const parsed = sectionTitleAt(updated, start);
  if (!parsed || parsed.from !== title.from || parsed.source !== value ||
      parsed.command !== title.command || parsed.protected !== title.protected) return;
  return sourceRewrites(title.source, value, title.from);
}

export function editSectionTitle(source: string, lineStart: number, command: string | undefined,
                                 apply: (edits: Rewrite[], live: () => boolean) => Promise<boolean>): boolean {
  const title = sectionTitleAt(source, lineStart);
  if (!title || (command && command !== title.command)) return false;
  let canceled = false;
  const modal = createModalShell({
    title: t('section.rename'), width: 496,
    bodyHtml: `<textarea class="settings-search" spellcheck="false" maxlength="8192" aria-label="${t('section.rename')}"
        style="width:100%;display:block;min-height:74px;max-height:40vh;resize:vertical;padding:10px;font:14px/1.65 var(--font-mono-geist)"></textarea>
      <div role="status" style="color:var(--ink-muted);font-size:12px"></div>`,
    footerHtml: `<button class="btn-subtle" data-close>${t('setCancel')}</button>
       <button class="btn-save">${t('sourceEdit.apply')}</button>`,
    onClose() { canceled = true; },
  });
  const field = qs<HTMLTextAreaElement>(modal.box, 'textarea');
  const button = qs<HTMLButtonElement>(modal.footer, '.btn-save');
  const status = qs(modal.box, '[role=status]');
  field.value = title.source;
  field.focus(); field.select();
  field.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat && !event.shiftKey) {
      event.preventDefault();
      button.click();
    }
  };
  button.onclick = async () => {
    const edits = titleEdits(source, lineStart, title, field.value);
    if (!edits) { status.textContent = t('sourceEdit.invalid'); return; }
    if (!edits.length) { modal.close(); return; }
    button.disabled = field.readOnly = true;
    if (await apply(edits, () => !canceled && modal.isOpen())) modal.close();
    else if (!canceled) status.textContent = t('app.documentChangedWhileCommand');
  };
  return true;
}
