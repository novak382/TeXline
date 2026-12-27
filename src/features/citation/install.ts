import type { LatexEditorController } from '../../editor/latexEditor';
import type { BibPeekEntry } from '../../editor/hoverPeek';

type ResolveContext = () => Promise<{ tex: string; current?: () => boolean } | null>;

// An intentionally cheap line-of-sight check before importing the balanced
// parser. Follow optional, volume and subsequent multicite groups, stopping
// when plain surrounding prose resumes.
export function nearCitation(text: string, center: number) {
  const pattern = /\\(?:cite(?:[pt]|al[tp]|author|yearpar|year|date|title|url|num|s)?|(?:auto|text|paren|foot|footfull|smart|super|full|no|(?:ft?|[ptsa])?vol)cites?)(?![A-Za-z@])\*?/ig;
  let match;
  while ((match = pattern.exec(text)) && match.index <= center) {
    if (pattern.lastIndex >= center) return true;
    let braces = 0, close = '';
    for (let i = pattern.lastIndex; i <= center; i++) {
      const c = text[i];
      if (braces || close) {
        if (i === center) return true;
        if (c === '\\') i++;
        else if (c === '{') braces++;
        else if (c === '}' && braces) braces--;
        else if (!braces && c === close) close = '';
      } else if (c === '{') braces++;
      else if (c === '[' || c === '(') close = c === '[' ? ']' : ')';
      else if (!/\s/.test(c)) break;
      if (i === center) return true;
    }
  }
  return false;
}

// Keep the editor's normal hit testing, focus and selection. Only load the
// parser and bubble after a plain click near a citation command.
export function installCitationEdit(editor: LatexEditorController, entries: () => BibPeekEntry[], active: () => boolean,
    resolveContext?: ResolveContext) {
  const view = editor.view;
  let ticket = 0;
  view.contentDOM.addEventListener('click', event => {
    const request = ++ticket;
    if (event.defaultPrevented || event.button || event.detail > 1 || event.shiftKey || event.ctrlKey ||
        event.altKey || event.metaKey || !active() || view.composing || editor.isSuggestingMode() ||
        view.state.readOnly || !view.state.selection.main.empty || view.state.selection.ranges.length > 1 ||
        (event.target as Element).closest('button,a,[data-tc-id],[contenteditable=false]')) return;
    const { doc, selection } = view.state;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return;
    const near = doc.sliceString(Math.max(0, pos - 8192), pos + 20);
    if (!nearCitation(near, Math.min(pos, 8192))) return;
    const anchor = view.coordsAtPos(pos);
    if (!anchor || Math.abs(anchor.left - event.clientX) > 18) return;
    const current = () => request === ticket && active() && view.state.doc === doc && !view.composing &&
      !view.state.readOnly && !editor.isSuggestingMode() && view.dom.isConnected;
    void Promise.all([import('./citationBubble'), resolveContext?.()]).then(([{ editCitation }, context]) => {
      const contextCurrent = context?.current;
      const stillHere = () => current() && view.state.selection.eq(selection) && (!contextCurrent || contextCurrent());
      if (stillHere() && view.root.activeElement === view.contentDOM) {
        editCitation(editor, pos, entries(), stillHere, context?.tex);
      }
    }).catch(error => console.warn('TeXline citation', error));
  });
}
