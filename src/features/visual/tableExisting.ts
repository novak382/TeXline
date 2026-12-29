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

export function openExistingTable(raw: string, apply: (plan: TablePatch) => boolean, anchor?: { left: number; bottom: number } | null, offset = -1): void {
  const model = parseTableSource(raw);
  const editable = canEditTable(model);
  let timer = 0;
  const compact = editable && model.rows.length <= 60 && model.rows.every(row => row.cells.length <= 10);
  let observer: ResizeObserver | undefined;
  const dispose = new AbortController();
  const { box, close, isOpen } = mountModal({
    boxClass: 'workbench-box tb-source',
    onClose: () => { clearTimeout(timer); observer?.disconnect(); dispose.abort(); },
    html: `<div class="wb-header"><strong class="wb-header-title">${t('chipTable')}</strong></div>
      <div class="tb-source-body">
        <div class="tb-fields"></div>
        <div id="tb-grid-wrap" class="wb-table-wrap"></div>
        <details class="tb-detail"><summary>${t('table.sourceDiff')}</summary><pre id="tb-code-preview" class="wb-code-preview"></pre></details>
      </div>
      <div class="workbench-foot"><output class="tb-delta" dir="auto"></output><span role="status"></span><div style="display:flex;gap:8px">
        <button class="btn-subtle" id="tb-cancel">${t('setCancel')}</button>
        <button class="btn-save" id="tb-apply">${t('beamer.apply')}</button>
      </div></div>`,
  });
  const code = qs(box, '#tb-code-preview');
  const grid = qs(box, '#tb-grid-wrap');
  const status = qs(box, '[role="status"]');
  const button = qs<HTMLButtonElement>(box, '#tb-apply');
  qs(box, '#tb-cancel').onclick = close;
  const details = qs<HTMLDetailsElement>(box, '.tb-detail');
  const delta = qs(box, '.tb-delta');
  if (compact) {
    box.parentElement!.classList.add('tb-layer');
    box.classList.add('tb-lens');
    function place() {
      if (!isOpen()) return;
      const w = box.offsetWidth, h = box.offsetHeight;
      const x = anchor ? anchor.left - w * .36 : (innerWidth - w) / 2;
      const y = anchor ? anchor.bottom + 12 : (innerHeight - h) / 2;
      box.style.left = Math.max(12, Math.min(innerWidth - w - 12, x)) + 'px';
      box.style.top = Math.max(12, Math.min(innerHeight - h - 12,
        y + h + 12 > innerHeight && y > h + 64 ? y - h - 48 : y)) + 'px';
    }
    observer = new ResizeObserver(place);
    observer.observe(box);
    window.addEventListener('resize', place, {signal: dispose.signal});
  } else {
    details.open = true;
    code.textContent = raw;
  }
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
  function preview() {
    if (!isOpen()) return;
    const next = plan();
    button.disabled = !next;
    status.textContent = next ? '' : t('table.editSource');
    if (!details.open) return;
    if (!next?.changes.length) { code.textContent = raw; return; }
    const fragment = document.createDocumentFragment();
    let pos = 0;
    for (const change of next.changes) {
      const mark = document.createElement('mark');
      mark.textContent = change.insert;
      fragment.append(raw.slice(pos, change.from), mark);
      pos = change.to;
    }
    fragment.append(raw.slice(pos));
    code.replaceChildren(fragment);
  }
  details.ontoggle = () => {
    if (details.open) preview();
    else code.replaceChildren();
  };
  function updateDelta(field: TableField) {
    const active = edits.has(field) ? field : edits.keys().next().value;
    const short = (v: string) => v.length > 32 ? v.slice(0, 31) + '…' : v || '∅';
    delta.textContent = active ? short(tableText(model,active)) + ' → ' + short(edits.get(active)!) +
      (edits.size > 1 ? '  +' + (edits.size - 1) : '') : '';
  }
  let target: HTMLInputElement | undefined;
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
      el.classList.toggle('tb-dirty', edits.has(field));
      updateDelta(field);
      clearTimeout(timer);
      button.disabled = false;
      status.textContent = '';
      if (details.open) code.replaceChildren();
      timer = window.setTimeout(preview, 115);
    };
    if (field.editable && offset >= field.from && offset <= field.to) target = el;
    el.ondblclick = () => el.select();
    el.onfocus = () => updateDelta(field);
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
  if (compact) {
    box.setAttribute('aria-label', t('chipTable'));
    const first = grid.querySelector<HTMLInputElement>('input:not([readonly])');
    (target ?? first)?.focus({preventScroll:true});
    if (target) {
      target.select();
      target.scrollIntoView({block:'nearest', inline:'nearest'});
    }
  }
  button.onclick = () => {
    if (!isOpen()) return;
    const next = plan();
    if (!next) { button.disabled = true; status.textContent = t("table.editSource"); return; }
    if (!next.changes.length || apply(next)) close();
    else {
      button.disabled = true;
      status.textContent = t('table.stale');
    }
  };
}
