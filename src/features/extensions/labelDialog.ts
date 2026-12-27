import { dirnamePath, IS_MACOS, IS_WINDOWS } from '../../bridge/platform';
import { createModalShell, escHtml, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { RenameBlocked, slashPath } from '../collaboration/bibRenamePlan';
import {
  inspectRenameTab, prepareRename, previewRename, publishRenameBatch, readRenameSource, reverseRenameBatch,
  validateRenameTabs, type PreparedRename, type RenameHost, type RenameSource,
} from '../collaboration/bibRename';
import { extractLabelAtCursor, isValidLabelKey } from './labelRefactor';
import { labelProject, verifyLabelTarget } from './labelProject';

function errorMessage(error: unknown, dir: string) {
  if (!(error instanceof RenameBlocked)) return t('bib.rename.unreadable');
  const message = error.reason === 'invalid' ? t('labelRef.invalid') :
    error.reason === 'changed' ? t('app.activeDocumentChangedSince') :
    error.reason === 'ambiguous' ? t('labelRef.ambiguous') :
    error.reason === 'duplicate' ? t('labelRef.duplicate') :
    error.reason === 'root' ? t('labelRef.root') : t(`bib.rename.${error.reason}`);
  return error.filePath ? message + ' · ' + error.filePath.slice(dir.length).replace(/^\//, '') +
    (error.line ? ':' + error.line + ':' + error.column : '') : message;
}

/** Hold target text, immutable document identities and disk hashes only.
 * Invalidate pending work on close or query change. No writes reach disk. */
export async function scanProjectLabels(host: RenameHost, from: string, live: () => boolean) {
  const root = slashPath(host.root), dir = dirnamePath(root);
  const scanned = new Map<string, RenameSource>();
  const current = () => { if (!live() || !host.current()) throw new RenameBlocked('changed'); };
  const plan = await labelProject(root, from, async path => {
    current();
    const { text, ...source } = await readRenameSource(path, dir);
    current();
    const tab = inspectRenameTab(host, path, source.sha256);
    scanned.set(path, { ...source, ...tab });
    return tab.doc?.toString() ?? text.replace(/\r\n?/g, '\n');
  });
  current();
  validateRenameTabs(host, scanned);
  const apply = async (to: string) => {
    if (!isValidLabelKey(to) || to === from) throw new RenameBlocked('invalid');
    if (plan.keys.has(to)) throw new RenameBlocked('duplicate');
    const fresh = new Map(), targets = new Set(plan.targets.map(item => item.filePath));
    for (const [file, prior] of scanned) {
      current();
      const disk = await readRenameSource(file, dir);
      if (disk.sha256 !== prior.sha256) throw new RenameBlocked('changed');
      if (!prior.buffer && targets.has(file)) fresh.set(file, host.editor.createBufferSnapshot(disk.text));
    }
    current();
    validateRenameTabs(host, scanned);
    const batch = prepareRename(host, scanned, plan, from, to, fresh, verifyLabelTarget);
    current();
    validateRenameTabs(host, scanned);
    publishRenameBatch(host, batch, false);
    return batch;
  };
  return { plan, apply, undo: (batch: PreparedRename[]) => reverseRenameBatch(host, batch, scanned) };
}

export function openLabelRefactorModal(host: RenameHost) {
  const { doc, selection } = host.editor.view.state;
  const key = escHtml(extractLabelAtCursor(doc.toString(), selection.main.head));
  let task = 0, timer = 0, busy = false;
  let scan: Awaited<ReturnType<typeof scanProjectLabels>> | undefined;
  let refresh: (() => void) | undefined;
  let batch: PreparedRename[] | undefined;
  const dir = dirnamePath(slashPath(host.root));
  const modal = createModalShell({
    title: t('labelRef.renameLabelAcrossProject'),
    width: 480,
    bodyHtml: `<div style="display:flex;align-items:center;gap:10px">
      <input id="lr-old" class="settings-search" spellcheck="false" maxlength="192" aria-label="${t('labelRef.currentLabel')}"
        placeholder="${t('labelRef.currentLabel')}" value="${key}" style="min-width:0;flex:1;padding-inline:10px">→
      <input id="lr-new" class="settings-search" spellcheck="false" maxlength="192" aria-label="${t('labelRef.newLabel')}"
        placeholder="${t('labelRef.newLabel')}" value="${key}" style="min-width:0;flex:1;padding-inline:10px"></div>
      <div id="lr-list" style="overflow:auto;max-height:32vh;margin-top:12px"></div>
      <div id="lr-summary" role="status" style="color:var(--ink-muted);font-size:12px;margin-top:8px"></div>`,
    footerHtml: `<button class="btn-subtle" id="lr-cancel">${t('setCancel')}</button>
      <button class="btn-save" id="lr-apply" disabled>${t('labelRef.applyRename')}</button>`,
    onClose() { ++task; window.clearTimeout(timer); },
  });
  const old = qs<HTMLInputElement>(modal.box, '#lr-old');
  const input = qs<HTMLInputElement>(modal.box, '#lr-new');
  const apply = qs<HTMLButtonElement>(modal.box, '#lr-apply');
  const cancel = qs<HTMLButtonElement>(modal.box, '#lr-cancel');
  const list = qs(modal.box, '#lr-list'), message = qs(modal.box, '#lr-summary');
  const validate = () => {
    if (!scan || busy || batch) return;
    refresh?.();
    const to = input.value;
    apply.disabled = true;
    if (to && to !== old.value && !isValidLabelKey(to)) message.textContent = t('labelRef.invalid');
    else if (to && to !== old.value && scan.plan.keys.has(to)) message.textContent = t('labelRef.duplicate');
    else {
      message.textContent = t('bib.rename.summary', { n: scan.plan.targets.length, count: scan.plan.count });
      apply.disabled = !to || to === old.value;
    }
  };
  const query = async () => {
    const seq = ++task;
    const live = () => seq === task && modal.isOpen();
    message.textContent = t('labelRef.scanningProject');
    try {
      if (!IS_WINDOWS && !IS_MACOS) throw new RenameBlocked('unreadable');
      const result = await scanProjectLabels(host, old.value, live);
      if (!live()) return;
      scan = result;
      refresh = previewRename(list, result.plan, dir, input);
      validate();
    } catch (err) {
      if (live()) message.textContent = errorMessage(err, dir);
    }
  };
  old.oninput = () => {
    task++;
    window.clearTimeout(timer);
    scan = refresh = undefined;
    apply.disabled = true;
    list.textContent = message.textContent = '';
    if (old.value) timer = window.setTimeout(query, 220);
  };
  input.oninput = validate;
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) { event.preventDefault(); apply.click(); }
  };
  apply.onclick = async () => {
    if (batch) { modal.close(); return; }
    if (!scan || busy || apply.disabled) return;
    old.disabled = input.disabled = apply.disabled = busy = true;
    message.textContent = t('bib.rename.scan');
    try {
      batch = await scan.apply(input.value);
      message.textContent = t('bib.rename.applied', { n: batch.length });
      cancel.textContent = t('bib.rename.undo');
      apply.textContent = t('bib.rename.done');
      apply.disabled = false;
      apply.focus();
    } catch (err) { message.textContent = errorMessage(err, dir); }
  };
  cancel.onclick = () => {
    try {
      if (batch) scan!.undo(batch);
      modal.close();
    } catch (err) {
      cancel.disabled = true;
      message.textContent = errorMessage(err, dir);
    }
  };
  if (key) { input.focus(); input.select(); void query(); }
  else old.focus();
}
