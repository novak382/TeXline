import { renderMathToElement } from '../../editor/mathPreview';
import { mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { isolateHistory } from '@codemirror/commands';
import { Transaction, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { maskTex } from '../paperMap/texScan';
import {
  FORMULA_ENVS as SUPPORTED_ENVS, formulaStructure, parseExistingFormulaEnv, planFormula,
  type FormulaChange, type FormulaEnvKind,
} from './formulaSource';
export { buildFormulaLatex, parseExistingFormulaEnv, type FormulaEnvKind } from './formulaSource';

export function formulaIsActive(doc: Text, from: number, to: number): boolean {
  // Only evaluated on explicit edit. A fixed lookbehind can start in the
  // middle of a listing or a disabled conditional and activate a false match.
  if (from < 0 || from >= to || to > doc.length || to - from > 196608) return false;
  const open = /\\begin\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|aligned|align\*?)\}/.exec(doc.sliceString(from, to));
  if (!open) return false;
  const context = doc.toString();
  const at = from + open.index;
  let first = at;
  while (first > 0 && context[first - 1] === '\\') first--;
  return (at - first) % 2 === 0 && maskTex(context).startsWith(open[0], at);
}

export function applyFormulaChanges(view: EditorView, base: number, changes: FormulaChange[]): void {
  if (!changes.length) return;
  view.dispatch({
    changes: changes.map(({ from, to, insert }) => ({ from: from + base, to: to + base, insert })),
    annotations: [Transaction.userEvent.of('input.apply'), isolateHistory.of('full')],
  });
  view.focus();
}

export function openFormulaWorkbench(opts: {
  existingSource?: string;
  insideMath?: boolean;
  onApply: (latex: string, changes: FormulaChange[]) => void;
}): boolean {
  const parsed = opts.existingSource === undefined ? null : parseExistingFormulaEnv(opts.existingSource);
  if (opts.existingSource !== undefined && !parsed) return false;
  let env: FormulaEnvKind = parsed?.env || 'pmatrix';
  let rows = parsed?.rows.map(row => [...row]) ?? [['a_{11}', 'a_{12}'], ['a_{21}', 'a_{22}']];
  const limits = formulaStructure(parsed?.rows ?? rows);
  const undoStack: { env: FormulaEnvKind; rows: string[][] }[] = [];

  const { box, close } = mountModal({
    onClose: () => cancelAnimationFrame(frame),
    html: `<div class="wb-header"><strong class="wb-header-title">${t('formula.equation')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="fm-add-row">${t('formula.row')}</button><button class="btn-subtle" id="fm-del-row">${t('formula.row2')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="fm-add-col">${t('formula.col')}</button><button class="btn-subtle" id="fm-del-col">${t('formula.col2')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="fm-undo" disabled>${t('menuUndo')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:18px;gap:14px"><div id="fm-katex-preview" style="min-height:84px;padding:16px;border-radius:10px;background:var(--bg-canvas);color:var(--ink-primary);box-shadow:var(--shadow-card);display:flex;align-items:center;justify-content:center;overflow-x:auto"></div><div id="fm-grid-wrap" class="wb-table-wrap"></div></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${t('comp.environment')}</div><select class="settings-select" id="fm-env" style="width:100%">${SUPPORTED_ENVS.map((e) => `<option value="${e}" ${e === env ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          <div class="wb-section"><div class="wb-section-title">LaTeX</div><pre id="fm-code-prev" class="wb-code-preview"></pre></div>
        </div>
      </div>
      <div class="workbench-foot"><span id="fm-warning" role="status"></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="fm-cancel">${t('setCancel')}</button><button class="btn-save" id="fm-apply">${t('beamer.apply')}</button></div></div>`,
  });

  const katexEl = qs(box, '#fm-katex-preview');
  const gridWrap = qs(box, '#fm-grid-wrap');
  const codePrev = qs(box, '#fm-code-prev');
  const undoBtn = qs<HTMLButtonElement>(box, '#fm-undo');
  const envSelect = qs<HTMLSelectElement>(box, '#fm-env');

  const setDisabled = (button: HTMLButtonElement, disabled: boolean) => {
    button.disabled = disabled;
    button.style.opacity = disabled ? '.38' : '';
    button.style.cursor = disabled ? 'default' : '';
  };
  const syncUndoButton = () => setDisabled(undoBtn, undoStack.length === 0);
  const pushUndo = () => {
    undoStack.push({ env, rows: rows.map((r) => [...r]) });
    if (undoStack.length > 40) undoStack.shift();
    syncUndoButton();
  };
  const performUndo = (): boolean => {
    const prev = undoStack.pop();
    if (!prev) return false;
    env = prev.env;
    rows = prev.rows;
    envSelect.value = env;
    syncUndoButton();
    renderGrid();
    return true;
  };

  const applyBtn = qs<HTMLButtonElement>(box, '#fm-apply');
  const warning = qs(box, '#fm-warning');
  const addRow = qs<HTMLButtonElement>(box, '#fm-add-row');
  const delRow = qs<HTMLButtonElement>(box, '#fm-del-row');
  const addCol = qs<HTMLButtonElement>(box, '#fm-add-col');
  const delCol = qs<HTMLButtonElement>(box, '#fm-del-col');
  const plan = () => planFormula(env, rows, !parsed && !opts.insideMath, parsed?.rows);
  let frame = 0;
  const updatePreview = () => {
    frame = 0;
    const edit = plan();
    setDisabled(applyBtn, !edit);
    warning.textContent = edit ? '' : t('formula.unsafeCell');
    codePrev.textContent = edit?.latex ?? opts.existingSource ?? '';
    if (!edit || !renderMathToElement(katexEl, { tex: edit.preview, displayMode: true, from: 0, to: 0 })) {
      katexEl.replaceChildren();
    }
  };

  const renderGrid = () => {
    setDisabled(addRow, rows.length >= 80);
    setDisabled(delRow, rows.length <= 1 || (rows.length <= (parsed?.rows.length ?? 0) && !limits.remove));
    setDisabled(addCol, rows[0].length >= 24 || env === 'cases' || rows.length * (rows[0].length + 1) > 2400);
    setDisabled(delCol, rows[0].length <= 1 || (rows[0].length <= (parsed?.rows[0].length ?? 0) && !limits.remove));
    for (const option of envSelect.options) {
      const display = /^align\*?$/.test(option.value);
      option.disabled = !!(display && opts.insideMath) || (option.value === 'cases' && rows[0].length > 2)
        || !!(parsed && option.value !== parsed.env && (limits.annotated || limits.positioned || display !== limits.display));
    }
    const tbl = document.createElement('table');
    tbl.className = 'wb-cell-table';
    rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((cell, c) => {
        const td = document.createElement('td');
        const prefix = c === 0 && limits.prefixes?.[r];
        if (prefix) {
          const token = document.createElement('span');
          token.textContent = prefix;
          token.title = t('formula.editSource');
          token.style.cssText = 'font-family:var(--editor-font);color:var(--ink-secondary);padding-inline:6px';
          td.appendChild(token);
        }
        const inp = document.createElement('input');
        inp.style.fontFamily = 'var(--editor-font)';
        inp.setAttribute('aria-label', t('formula.cell', { r: r + 1, c: c + 1 }));
        inp.value = cell;
        if (/[\r\n]/.test(cell)) {
          inp.value = cell.replace(/\s*[\r\n]+\s*/g, ' ');
          inp.readOnly = true;
          inp.title = t('formula.editSource');
        }
        let cellDirtyInFocus = false;
        inp.onfocus = () => { cellDirtyInFocus = false; };
        inp.oninput = () => {
          if (inp.readOnly) return;
          if (!cellDirtyInFocus) {
            pushUndo();
            cellDirtyInFocus = true;
          }
          rows[r][c] = inp.value;
          if (!frame) frame = requestAnimationFrame(updatePreview);
        };
        td.appendChild(inp);
        tr.appendChild(td);
      });
      tbl.appendChild(tr);
    });
    gridWrap.replaceChildren(tbl);
    cancelAnimationFrame(frame);
    updatePreview();
  };

  envSelect.onchange = () => {
    if (envSelect.selectedOptions[0]?.disabled) { envSelect.value = env; return; }
    pushUndo();
    env = envSelect.value as FormulaEnvKind;
    if (env === 'cases' && rows[0].length === 1) rows.forEach(row => row.push(''));
    renderGrid();
  };
  addRow.onclick = () => { pushUndo(); rows.push(Array(rows[0].length).fill('')); renderGrid(); };
  delRow.onclick = () => { pushUndo(); rows.pop(); renderGrid(); };
  addCol.onclick = () => { pushUndo(); rows.forEach(r => r.push('')); renderGrid(); };
  delCol.onclick = () => { pushUndo(); rows.forEach(r => r.pop()); renderGrid(); };
  undoBtn.onclick = () => { performUndo(); };
  box.addEventListener('keydown', ev => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'z') {
      ev.preventDefault();
      ev.stopPropagation();
      performUndo();
    }
  });
  qs(box, '#fm-cancel').onclick = close;
  applyBtn.onclick = () => {
    const edit = plan();
    if (!edit) return;
    if (!parsed || edit.changes.length) opts.onApply(edit.latex, edit.changes);
    close();
  };
  syncUndoButton();
  renderGrid();
  return true;
}
