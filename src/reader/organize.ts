import './organize.css';
import type { PdfViewerController } from '../pdf/pdfViewer';
import { monoIcon, renderMonoSvg } from '../ui/icons';
import { detachLiquidGlassElement } from '../ui/liquidGlass';
import { ImportedPdf, mountGrid } from './organizeGrid';
import { formatRanges, indices, maxInputBytes, maxPageCount, maxSources, OrganizerModel, packSources, parseRanges, splitPlans } from './organizeModel';
import type { PagePlan } from './readerTypes';

interface Options {
  desk: HTMLElement;
  viewer: PdfViewerController;
  name: string;
  pages?: number[];
  sourceBytes?: number;
  t: (key:string) => string;
  tip: (key:string) => void;
  save: (plan:PagePlan|PagePlan[], others:File[], signal:AbortSignal, split:boolean) => Promise<boolean>;
  closed: () => void;
}

export function openOrganizer(opts: Options): () => void {
  const {viewer,desk} = opts;
  const primary = viewer.getReaderDocument();
  if (!primary || primary.numPages > maxPageCount || (opts.sourceBytes ?? 0) > maxInputBytes) {
    opts.tip(primary ? 'readerPages.limit' : 'readerPages.readFailed');
    opts.closed();
    return () => {};
  }
  const positions = opts.pages?.length ? opts.pages : [viewer.getCurrentPageNumber()];
  const model = new OrganizerModel(primary.numPages,positions.map(p => p-1));
  const t = (id:string) => opts.t('readerPages.' + id);
  const root = document.createElement('div');
  root.id = 'r-organize';
  root.className = 'org-scrim modal-backdrop visible';
  const button = (key:string, icon = '', label = !icon, style='') =>
    `<button type="button" data-org-action="${key}" aria-label="${t(key)}" title="${t(key)}" class="${style}">${icon}${label ? '<span>'+t(key)+'</span>' : ''}</button>`;
  const undo = renderMonoSvg('<path d="M2 6h7a4 4 0 0 1 0 8H7M5 3 2 6l3 3"/>');
  const redo = renderMonoSvg('<path d="M14 6H7a4 4 0 0 0 0 8h2M11 3l3 3-3 3"/>');
  const bin = renderMonoSvg('<path d="M2 4h12M6 4V2h4v2M4 4l.6 9a1 1 0 0 0 1 1h4.8a1 1 0 0 0 1-1l.6-9M6.7 7v4M9.3 7v4"/>');
  const split = renderMonoSvg('<path d="M5.5 2H2v12h3.5M10.5 2H14v12h-3.5M8 1.5v2M8 7v2M8 12.5v2"/>');
  const extract = renderMonoSvg('<rect x="2" y="2" rx="1.4" width="7.6" height="12"/><path d="M6.5 8h8m-2.7-3L14.5 8l-2.7 3"/>');
  root.innerHTML = `<section role="dialog" aria-modal="true" aria-labelledby="org-title" class="workbench-box org-window">
    <div class="org-head">
      <strong id="org-title">${t('title')}</strong><span class="org-filename"></span>
      ${button('undo',undo)}${button('redo',redo)}<i></i>
      ${button('append',monoIcon('plus'),true)}${button('split',split,true)}
      ${button('close',monoIcon('close'))}
      <input id="org-files" type="file" accept="application/pdf,.pdf" multiple hidden>
    </div>
    <div class="org-main">
      <div id="org-grid" tabindex="0" role="listbox" aria-multiselectable="true" aria-label="${t('title')}"></div>
    </div>
    <div class="org-foot">
      <div class="org-selection"><input id="org-range" type="text" spellcheck="false" aria-label="${t('range')}" placeholder="1–3, 5">
        ${button('all')}<span id="org-count"></span></div>
      <div class="org-tools">${button('left',monoIcon('arrowLeft'))}${button('right',monoIcon('arrowRight'))}
        ${button('reverse',monoIcon('refresh'))}${button('rotate',monoIcon('refresh'))}${button('delete',bin)}</div>
      <div class="org-exports">${button('extract',extract,true)}${button('save','',true,'org-primary')}</div>
    </div>
    <div class="org-parts" hidden>
      <select id="org-mode" aria-label="${t('split')}"><option value="groups">${t('groups')}</option><option value="every">${t('every')}</option></select>
      <input id="org-parts" type="text" spellcheck="false" aria-label="${t('groups')}" placeholder="1–3, 4–6">
      <span id="org-output" aria-live="polite"></span>
      ${button('cancel')}${button('exportSplit','',true,'org-primary')}
    </div>
    <div class="org-discard" hidden>${button('keep')}${button('discard','',true,'org-primary')}</div>
    <div class="org-progress" hidden><span role="status">${t('busy')}</span>${button('cancel')}</div>
  </section>`;
  const el = <T extends HTMLElement = HTMLElement>(selector:string) => root.querySelector<T>(selector)!;
  const action = (key:string) => el<HTMLButtonElement>(`[data-org-action="${key}"]`);
  const grid = el('#org-grid'), box = el('.org-window');
  const range = el<HTMLInputElement>('#org-range'), files = el<HTMLInputElement>('#org-files');
  const parts = el<HTMLInputElement>('#org-parts'), mode = el<HTMLSelectElement>('#org-mode');
  const output = el('#org-output'), count = el('#org-count');
  const initial = document.activeElement;
  el('.org-filename').textContent = opts.name;
  el('.org-filename').title = opts.name;
  desk.appendChild(root);
  let disposed = false, invalid = false, job: AbortController | undefined;
  let sheet: 'foot'|'parts'|'discard'|'progress' = 'foot';
  const display = mountGrid({
    host:grid, primary, viewer, model, name:opts.name, t:opts.t,
    blocked:()=>sheet !== 'foot' || disposed,
    changed:(move=false)=> { refresh(move); },
  });

  function refresh(move=false, editing=false) {
    if (disposed) return;
    if (!editing) {
      range.value = formatRanges(model.selected);
      invalid = false;
    }
    const n = model.pages.length;
    range.setAttribute('aria-invalid',String(invalid));
    range.title = t(invalid ? 'invalid' : 'range');
    count.textContent = `${model.selected.length} / ${n}`;
    count.title = t('selected') + ' ' + count.textContent;
    action('undo').disabled = !model.canUndo;
    action('redo').disabled = !model.canRedo;
    action('left').disabled = invalid || !model.canMoveLeft;
    action('right').disabled = invalid || !model.canMoveRight;
    action('delete').disabled = invalid || !model.canDelete;
    for (const name of ['rotate','reverse','extract','save']) action(name).disabled = invalid;
    action('split').disabled = invalid || n<2;
    const ready = sheet === 'foot';
    grid.inert = !ready;
    for (const button of root.querySelectorAll<HTMLButtonElement>('.org-head button')) {
      if (button.dataset.orgAction !== 'close') button.hidden = !ready;
    }
    el('.org-head i').hidden = !ready;
    for (const panel of ['foot','parts','discard','progress']) el('.org-'+panel).hidden = sheet !== panel;
    if (move) display.reveal();
    else display.paint();
  }

  function dispose() {
    if (disposed) return;
    disposed=true;
    job?.abort();
    display.destroy();
    detachLiquidGlassElement(box);
    root.remove();
    if (initial instanceof HTMLElement && initial.isConnected) initial.focus({preventScroll:true});
    opts.closed();
  }
  function focusGrid() { grid.focus({preventScroll:true}); }
  function restore() {
    if (disposed) return;
    sheet='foot';
    refresh();
    focusGrid();
  }
  function close() {
    if (job) { job.abort(); return; }
    if (sheet !== 'foot') { restore(); return; }
    if (model.changed) {
      sheet='discard'; refresh();
      action('keep').focus();
    } else dispose();
  }

  function errorMessage(error: unknown, fallback: string) {
    const message = error instanceof Error ? error.message : '';
    if (!disposed) opts.tip(/^reader(Pages|Write)\.[a-zA-Z]+$/.test(message) ? message : 'readerPages.' + fallback);
  }
  function startJob() {
    job = new AbortController();
    sheet = 'progress';
    refresh();
    display.release();
    el<HTMLButtonElement>('.org-progress button').focus();
    return job.signal;
  }
  async function add(batch: File[]) {
    if (disposed || !batch.length || job) return;
    if (model.files.length+batch.length>=maxSources ||
        model.files.concat(batch).reduce((n,f)=>n+f.size, opts.sourceBytes || 0)>maxInputBytes) {
      opts.tip('readerPages.limit');
      return;
    }
    const signal = startJob();
    const reader = new ImportedPdf();
    signal.addEventListener('abort',()=>void reader.destroy(),{once:true});
    const additions: {file:File;count:number}[] = [];
    try {
      let total = model.originalCount;
      for (const file of batch) {
        signal.throwIfAborted();
        if (!file.size || !/\.pdf$/i.test(file.name)) throw Error('readerPages.readFailed');
        const pdf = await reader.get(file);
        signal.throwIfAborted();
        total+=pdf.numPages;
        if (total>maxPageCount) throw Error('readerPages.limit');
        additions.push({file,count:pdf.numPages});
      }
      model.append(additions);
    } catch (e) {
      if (!signal.aborted) errorMessage(e,'readFailed');
    } finally {
      await reader.destroy();
      job = undefined;
      if (!disposed) { restore(); display.reveal(); }
    }
  }

  function splitPreview() {
    const every = mode.value === 'every';
    const result = splitPlans(model.pages, parts.value,every);
    action('exportSplit').disabled = !result;
    parts.setAttribute('aria-invalid',String(!result));
    output.textContent = result ?
      `${result.length} ${t('parts')} · ${result.reduce((n,part)=>n+part.length,0)} / ${model.pages.length} ${t('pages')}` :
      t('splitLimit');
    return result;
  }
  function newSplit() {
    const n = model.pages.length;
    const mid = Math.floor(n/2);
    const every = mode.value === 'every';
    const from = (a:number,b:number)=>a===b?String(a):`${a}–${b}`;
    parts.value = every ? String(Math.ceil(n/50)) : from(1,mid)+', '+from(mid+1,n);
    parts.setAttribute('aria-label',t(mode.value));
    splitPreview();
    parts.focus();
    parts.select();
  }
  async function save(what:'save'|'extract'|'exportSplit') {
    if (job || invalid || disposed) return;
    const split = what === 'exportSplit';
    const groups = split ? splitPreview() : [what==='extract' ? model.selected.map(i=>model.pages[i]) : model.pages];
    if (!groups) return;
    const signal = startJob();
    let ok = false;
    try {
      const {plans,others} = packSources(groups, model.files);
      ok = await opts.save(split ? plans : plans[0],others,signal,split);
    } catch (e) {
      if (!signal.aborted) errorMessage(e,'saveFailed');
    } finally {
      job = undefined;
      if (!disposed) {
        if (ok && what==='save') dispose();
        else if (split && !ok) { sheet='parts'; refresh(); splitPreview(); parts.focus(); }
        else restore();
      }
    }
  }
  const actions: Record<string,()=>void> = {
    close, cancel:close, discard:dispose, keep:restore,
    append:()=>files.click(),
    all:()=>model.select(indices(model.pages.length)),
    left:()=>model.move(-1), right:()=>model.move(1), rotate:()=>model.rotate(90), reverse:()=>model.rotate(-90),
    delete:()=>model.remove(), undo:()=>model.undo(), redo:()=>model.redo(),
    split:()=> { sheet='parts'; refresh(); newSplit(); },
    extract:()=>void save('extract'),save:()=>void save('save'),exportSplit:()=>void save('exportSplit'),
  };
  root.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('[data-org-action]');
    if (!button) return;
    const key = button.dataset.orgAction!;
    if (button.disabled || button.closest('[hidden]') || disposed) return;
    actions[key]?.();
    if (sheet==='foot' && !disposed && key!=='append') {
      refresh(key!=='all');
      if (button.disabled) focusGrid();
    }
  });
  files.onchange = () => {
    const batch=Array.from(files.files || []);
    files.value='';
    void add(batch);
  };
  mode.onchange = newSplit;
  parts.oninput = splitPreview;
  range.oninput = () => {
    const selection = parseRanges(range.value, model.pages.length);
    if (selection) model.select(selection.flat());
    invalid=!selection;
    refresh(false,true);
  };
  range.onfocus = () => range.select();
  range.onchange = () => { if (!invalid) refresh(true); };
  root.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.defaultPrevented || e.isComposing || e.keyCode===229) return;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (k==='escape') { e.preventDefault(); if (invalid) { refresh();focusGrid(); } else close(); return; }
    if (k==='tab') {
      const all = Array.from(root.querySelectorAll<HTMLElement>('button:enabled, input, select, [tabindex="0"]'))
        .filter(el=>!!el.getClientRects().length && !el.inert);
      if (all.length && document.activeElement === all[e.shiftKey ? 0 : all.length-1]) {
        e.preventDefault(); all[e.shiftKey ? all.length-1 : 0].focus();
      }
      return;
    }
    if (sheet==='parts' && e.target===parts && k==='enter') { e.preventDefault();action('exportSplit').click();return; }
    if (sheet!=='foot') return;
    if (e.target===range) {
      if (k==='enter' && !invalid) { e.preventDefault(); refresh(true); focusGrid(); }
      return;
    }
    let name = '';
    if (ctrl) {
      if (k==='a') name='all';
      if (k==='z') name=e.shiftKey?'redo':'undo';
      if (k==='y') name='redo';
      if (k==='s') name='save';
    } else if (e.altKey) {
      if (k==='arrowleft') name='left';
      if (k==='arrowright') name='right';
    } else if (k==='delete' && !e.repeat) name='delete';
    else if (k==='r') name=e.shiftKey?'reverse':'rotate';
    if (name) {
      e.preventDefault();
      action(name).click();
      if (sheet==='foot') focusGrid();
    }
  });
  root.addEventListener('pointerdown', e => {
    if (e.target===root) { e.preventDefault(); close(); }
    else if (!(e.target as Element).closest('button, input, select, #org-grid')) e.preventDefault();
  });
  root.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();});
  refresh(true); focusGrid();
  return dispose;
}
