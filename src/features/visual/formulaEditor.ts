import { renderMathToElement } from '../../editor/mathPreview';
import { mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

export type FormulaEnvKind = 'pmatrix' | 'bmatrix' | 'Bmatrix' | 'vmatrix' | 'Vmatrix' | 'matrix' | 'cases' | 'aligned' | 'align' | 'align*';
const SUPPORTED_ENVS: FormulaEnvKind[] = ['pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'matrix', 'cases', 'aligned', 'align', 'align*'];

export function parseExistingFormulaEnv(src: string): { env: FormulaEnvKind; rows: string[][] } | null {
  const m = /\\begin\{(pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|aligned|align\*?)\}([\s\S]*?)\\end\{\1\}/.exec(src);
  if (!m) return null;
  const raw = m[2].trim().split(/\\\\(?:\[[^\]]*\])?/).map((r) => r.trim()).filter((r, i, a) => r.length > 0 || i < a.length - 1);
  const rows = raw.length ? raw.map((r) => r.split(/(?<!\\)&/).map((c) => c.trim())) : [['', '']];
  const cols = Math.min(24, Math.max(1, ...rows.map((r) => r.length)));
  return { env: m[1] as FormulaEnvKind, rows: rows.slice(0, 500).map((r) => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]) };
}

export function buildFormulaLatex(env: FormulaEnvKind, rows: string[][], wrapDisplayMath: boolean): string {
  const inner = `\\begin{${env}}\n${rows.map((r) => '  ' + r.join(' & ')).join(' \\\\\n')}\n\\end{${env}}`;
  return !wrapDisplayMath || env === 'align' || env === 'align*' ? inner : `\\[\n${inner}\n\\]`;
}

export function openFormulaWorkbench(opts: { existingSource?: string; insideMath?: boolean; onApply: (latex: string) => void }): void {
  const parsed = opts.existingSource ? parseExistingFormulaEnv(opts.existingSource) : null;
  let env: FormulaEnvKind = parsed?.env || 'pmatrix', rows: string[][] = parsed?.rows || [['a_{11}', 'a_{12}'], ['a_{21}', 'a_{22}']];
  const undoStack: string[] = [], pushUndo = () => { undoStack.push(JSON.stringify({ env, rows })); if (undoStack.length > 40) undoStack.shift(); };

  const { box, close } = mountModal({
    html: `<div class="wb-header"><strong class="wb-header-title">${L('公式', 'Equation')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="fm-add-row">${L('+ 行', '+ Row')}</button><button class="btn-subtle" id="fm-del-row">${L('− 行', '− Row')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="fm-add-col">${L('+ 列', '+ Col')}</button><button class="btn-subtle" id="fm-del-col">${L('− 列', '− Col')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="fm-undo">${L('撤销', 'Undo')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:18px;gap:14px"><div id="fm-katex-preview" style="min-height:84px;padding:16px;border-radius:10px;background:#ffffff;box-shadow:var(--shadow-card);display:flex;align-items:center;justify-content:center;overflow-x:auto"></div><div id="fm-grid-wrap" class="wb-table-wrap"></div></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${L('环境', 'Environment')}</div><select class="settings-select" id="fm-env" style="width:100%">${SUPPORTED_ENVS.map((e) => `<option value="${e}" ${e === env ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          <div class="wb-section"><div class="wb-section-title">LaTeX</div><pre id="fm-code-prev" class="wb-code-preview"></pre></div>
        </div>
      </div>
      <div class="workbench-foot"><span></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="fm-cancel">${L('取消', 'Cancel')}</button><button class="btn-save" id="fm-apply">${L('应用', 'Apply')}</button></div></div>`,
  });

  const katexEl = qs(box, '#fm-katex-preview'), gridWrap = qs(box, '#fm-grid-wrap'), codePrev = qs(box, '#fm-code-prev');
  const updatePreview = () => {
    codePrev.textContent = buildFormulaLatex(env, rows, !parsed && !opts.insideMath);
    renderMathToElement(katexEl, { tex: buildFormulaLatex(env === 'align' || env === 'align*' ? 'aligned' : env, rows, false), displayMode: true, from: 0, to: 0 });
  };
  const renderGrid = () => {
    const tbl = document.createElement('table'); tbl.className = 'wb-cell-table';
    rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((cell, c) => {
        const td = document.createElement('td'), inp = document.createElement('input');
        inp.style.fontFamily = 'var(--editor-font)'; inp.value = cell;
        inp.oninput = () => { rows[r][c] = inp.value; updatePreview(); };
        td.appendChild(inp); tr.appendChild(td);
      });
      tbl.appendChild(tr);
    });
    gridWrap.innerHTML = ''; gridWrap.appendChild(tbl); updatePreview();
  };

  qs<HTMLSelectElement>(box, '#fm-env').onchange = (e) => {
    pushUndo(); env = (e.target as HTMLSelectElement).value as FormulaEnvKind;
    if (env === 'cases' && rows[0].length !== 2) rows = rows.map((r) => [r[0] || '', r[1] || '\\text{otherwise}']);
    renderGrid();
  };
  qs(box, '#fm-add-row').onclick = () => { if (rows.length < 80) { pushUndo(); rows.push(Array(rows[0].length).fill('')); renderGrid(); } };
  qs(box, '#fm-del-row').onclick = () => { if (rows.length > 1) { pushUndo(); rows.pop(); renderGrid(); } };
  qs(box, '#fm-add-col').onclick = () => { if (rows[0].length < 24) { pushUndo(); rows.forEach((r) => r.push('')); renderGrid(); } };
  qs(box, '#fm-del-col').onclick = () => { if (rows[0].length > 1) { pushUndo(); rows.forEach((r) => r.pop()); renderGrid(); } };
  qs(box, '#fm-undo').onclick = () => { const p = undoStack.pop(); if (p) { ({ env, rows } = JSON.parse(p)); qs<HTMLSelectElement>(box, '#fm-env').value = env; renderGrid(); } };
  qs(box, '#fm-cancel').onclick = close;
  qs(box, '#fm-apply').onclick = () => { opts.onApply(buildFormulaLatex(env, rows, !parsed && !opts.insideMath)); close(); };
  renderGrid();
}
