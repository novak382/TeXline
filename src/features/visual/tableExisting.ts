import { isolateHistory } from '@codemirror/commands';
import { Transaction, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { maskTex } from '../paperMap/texScan';
import { canEditTable, parseTableSource, patchTableSource, tableText, type TableField, type TablePatch } from './tableSource';

export function tableIsActive(doc: Text, from: number, raw: string): boolean {
  if (raw.length > 262144) return false;
  const open = /^\s*\\begin\s*\{/.exec(raw);
  if (!open || !/\\end\s*\{[a-zA-Z@]+\*?\}\s*$/.test(raw)) return false;
  const at = from + open[0].indexOf('\\');
  const active = maskTex(doc.toString());
  let first = at;
  while (first > 0 && active[first - 1] === '\\') first--;
  return (at - first) % 2 === 0 && active.startsWith('\\begin', at);
}

/** Dispatch only exact cell/title changes. Any mismatch or intervening edit
 * invalidates the plan. Never replace the float as a single text range. */
export function applyTablePatch(view: EditorView, base: number, raw: string, plan: TablePatch): boolean {
  const doc = view.state.doc;
  if (view.state.readOnly || !Number.isInteger(base) || base < 0 || base + raw.length > doc.length ||
      doc.sliceString(base, base + raw.length) !== raw) return false;
  if (!plan.changes.length) return raw === plan.latex;
  let end = 0;
  for (const { from, to, insert } of plan.changes) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < end || to < from || to > raw.length || typeof insert !== 'string') return false;
    end = to;
  }
  const verified = patchTableSource(parseTableSource(raw), plan.changes);
  if (!verified || verified.latex !== plan.latex || verified.changes.length !== plan.changes.length) return false;
  const changes = verified.changes.map(({ from, to, insert }) => ({ from: base + from, to: base + to, insert }));
  const tr = view.state.update({
    changes,
    annotations: [Transaction.userEvent.of('input.apply'), isolateHistory.of('full')],
  });
  let outside = false;
  tr.changes.iterChangedRanges((from, to) => { if (from < base || to > base + raw.length) outside = true; });
  if (outside || !tr.docChanged || tr.newDoc.sliceString(base, base + plan.latex.length) !== plan.latex ||
      tr.newDoc.length !== doc.length - raw.length + plan.latex.length) return false;
  view.dispatch(tr);
  view.focus();
  return true;
}

export function openExistingTable(raw: string, apply: (plan: TablePatch) => boolean): void {
  const model = parseTableSource(raw);
  const editable = canEditTable(model);
  let frame = 0;
  const { box, close, isOpen } = mountModal({
    boxClass: 'workbench-box tb-source',
    onClose: () => { if (frame) cancelAnimationFrame(frame); },
    html: `<div class="wb-header"><strong class="wb-header-title">${t('chipTable')}</strong></div>
      <div class="tb-source-body">
        <div class="tb-fields"></div>
        <div id="tb-grid-wrap" class="wb-table-wrap"></div>
        <pre id="tb-code-preview" class="wb-code-preview"></pre>
      </div>
      <div class="workbench-foot"><span role="status"></span><div style="display:flex;gap:8px">
        <button class="btn-subtle" id="tb-cancel">${t('setCancel')}</button>
        <button class="btn-save" id="tb-apply">${t('beamer.apply')}</button>
      </div></div>`,
  });
  const code = qs(box, '#tb-code-preview');
  const grid = qs(box, '#tb-grid-wrap');
  const status = qs(box, '[role="status"]');
  const button = qs<HTMLButtonElement>(box, '#tb-apply');
  qs(box, '#tb-cancel').onclick = close;
  code.textContent = raw;
  if (!editable) {
    button.disabled = true;
    status.textContent = t(model.mode === 'readonly' ? 'table.readOnly' : 'table.editSource');
    return;
  }

  const edits = new Map<TableField, string>();
  box.addEventListener('paste', ev => {
    // A native text input would silently concatenate multiple rows.
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (/[\t\r\n]/.test(text.replace(/\r?\n$/, ''))) {
      ev.preventDefault();
      status.textContent = t('table.pasteOne');
    }
  });
  function plan(): TablePatch | null {
    return patchTableSource(model, Array.from(edits, ([{ from, to }, insert]) => ({ from, to, insert })));
  }
  function preview(field: TableField) {
    frame = 0;
    const next = plan();
    button.disabled = !next;
    status.textContent = next ? '' : t('table.editSource');
    if (!next?.changes.length) { code.textContent = raw; return; }
    const fragment = document.createDocumentFragment();
    let pos = 0, active: HTMLElement | undefined;
    for (const change of next.changes) {
      const mark = document.createElement('mark');
      mark.textContent = change.insert;
      fragment.append(raw.slice(pos, change.from), mark);
      pos = change.to;
      if (change.from === field.from) active = mark;
    }
    fragment.append(raw.slice(pos));
    code.replaceChildren(fragment);
    if (active) {
      const area = code.getBoundingClientRect(), range = active.getBoundingClientRect();
      if (range.top < area.top || range.bottom > area.bottom) code.scrollTop += range.top - area.top - area.height / 2;
      if (range.left < area.left || range.right > area.right) code.scrollLeft += range.left - area.left - area.width / 2;
    }
  }
  function input(field: TableField, name: string): HTMLInputElement {
    const el = document.createElement('input');
    const original = tableText(model, field);
    el.setAttribute('aria-label', name);
    el.spellcheck = false;
    el.readOnly = !field.editable;
    el.value = field.editable ? original : original.replace(/\r\n?|\n/g, ' ');
    if (!field.editable) el.title = original;
    else el.oninput = () => {
      if (el.value === original) edits.delete(field);
      else edits.set(field, el.value);
      if (model.rows.length < 150 && raw.length < 32768) preview(field);
      else {
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => preview(field));
      }
    };
    return el;
  }
  function title(field: TableField, id: string, name: string) {
    const label = document.createElement('label');
    label.textContent = name;
    const el = input(field, name);
    el.id = id;
    el.className = 'settings-search';
    label.append(el);
    qs(box, '.tb-fields').append(label);
  }
  const caption = model.captions[0];
  if (caption) title(caption, 'tb-cap', t('table.caption'));
  if (caption?.short) title(caption.short, 'tb-short', t('table.short'));
  const table = document.createElement('table');
  table.className = 'wb-cell-table';
  for (let i = 0; i < model.rows.length; i++) {
    const tr = table.insertRow();
    for (const cell of model.rows[i].cells) {
      const td = tr.insertCell();
      td.colSpan = cell.colspan;
      const el = input(cell, t('table.cell', { v0: i + 1, v1: cell.column + 1 }));
      const align = model.aligns[cell.column];
      el.style.textAlign = cell.colspan > 1 || align === 'c' ? 'center' : align === 'l' ? 'left' : 'right';
      td.append(el);
    }
  }
  grid.append(table);
  button.onclick = () => {
    if (!isOpen()) return;
    const next = plan();
    if (!next) return;
    if (!next.changes.length || apply(next)) close();
    else {
      button.disabled = true;
      status.textContent = t('table.stale');
    }
  };
}
