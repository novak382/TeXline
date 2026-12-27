import { joinPlatformPath } from '../../bridge/platform';
import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { getCurrentLang, t } from '../../ui/i18n';
import { buildCitation, citationForms, citationWithoutPages } from '../citation/citationSource';
import { bibliographyNames, maskTex } from '../paperMap/texScan';
import { lookupBibtexByIdentifier, parseIdentifier } from './bibLookup';
import { bibliographyInverse, checkLibraries } from './bibLibraries';
import { type BibEntry, scanBibliography, parseBibEntries, patchBibEntryInSource,
  identifiers, idForLookup, hasSameIdentity, metadataProposal, prepareFetchedRecord, validFieldValue, validKey } from './bibSource';
import './bibModal.css';

export { type BibEntry, parseBibEntries, patchBibEntryInSource } from './bibSource';

const formatAuthors = (authors: { family?: string; given?: string; suffix?: string; name?: string; literal?: string }[] | undefined): string =>
  (authors || []).map(a => a.literal || a.name ? '{' + (a.literal || a.name) + '}' :
    [a.family, a.suffix, a.given].filter(Boolean).join(', ')).filter(Boolean).join(' and ');

const labels = {
  title: 'bib.manager.title', author: 'bib.manager.author', journal: 'bib.manager.journal',
  journaltitle: 'bib.manager.journal', booktitle: 'bib.manager.booktitle', year: 'bib.year',
  volume: 'bib.manager.volume', pages: 'bib.manager.pages', doi: 'bib.manager.doi', url: 'bib.manager.url',
  editor: 'bib.manager.editor', number: 'bib.manager.number', publisher: 'bib.manager.publisher',
  isbn: 'bib.manager.isbn', issn: 'bib.manager.issn',
} as const;
const fieldLabel = (name: string) => t(labels[name as keyof typeof labels]);

export function openBibliographyModal(opts: {
  docDir: string;
  currentTex: string;
  currentFilePath: string;
  onInsertCite: (latex: string) => boolean;
  onOpenBibInEditor: (bibPath: string) => void;
  onRenameKey: (path: string, key: string, expectedBib: string) => Promise<boolean>;
  isBibDirty: (path: string) => boolean;
  readOpenBib?: (path: string) => string | undefined;
  onSaved: (path: string, sha: string, mtime?: number) => void;
}): void {
  let bibContent = '', bibSha256 = '', bibHasBom = false, bibReadOk = false;
  let entries: BibEntry[] = [], selectedIdx = -1, searchQ = '', lookupSeq = 0, loadSeq = 0;
  let busy = false, dirty = false, limit = 80;
  const checked = new Map<string, string>(), stamps = new Map<string, string>();
  let inverse: ReturnType<typeof bibliographyInverse> | undefined, undone = false;
  const isBib = /\.bib$/i.test(opts.currentFilePath);
  const source = isBib ? '' : maskTex(opts.currentTex);
  const files = isBib ? [opts.currentFilePath] : opts.docDir ?
    Array.from(new Set(bibliographyNames(source)), name => joinPlatformPath(opts.docDir, name)) : [];
  const declared = /\\(?:bibliography|add(?:global|section)?bibresource)\b/.test(source);
  let bibPath = files[0] || (opts.docDir && !declared ? joinPlatformPath(opts.docDir, 'references.bib') : '');
  const forms = citationForms(opts.currentTex, getCurrentLang());
  const dismiss = new AbortController();
  const modal = mountModal({
    boxClass: 'workbench-box bib-window',
    boxStyle: 'width:880px;height:600px',
    closeOnEsc: false, closeOnBackdrop: false,
    onClose: () => { lookupSeq++; loadSeq++; dismiss.abort(); },
    html: `
      <div class="wb-header">
        <div class="bib-heading"><strong class="wb-header-title" id="bib-dlg-title">${t('bib.bibliography')}</strong>
          <span id="bib-path-lbl"></span><select id="bib-source" class="settings-select" aria-label="${t('bib.manager.match')}"></select>
        </div>
        <div class="wb-toolbar">
          <button class="btn-subtle" id="bib-add-new">${t('beamer.new')}</button><button class="btn-subtle" id="bib-import-raw">${t('bib.import')}</button>
          <button class="btn-subtle" id="bib-doi">${t('bib.doiArxiv')}</button><button class="btn-subtle" id="bib-zotero">${t('bib.manager.zotero')}</button>
          <button class="btn-subtle" id="bib-link-file">${t('bib.linkBib')}</button>
        </div>
      </div>
      <div class="wb-split list-detail">
        <div class="bib-library">
          <div class="bib-filter"><input class="settings-search" id="bib-search" placeholder="${t('bib.searchOrPasteDoi')}" />
          <button id="bib-clear" class="btn-subtle" hidden>${t('bib.manager.clear')}</button></div>
          <div id="bib-list"></div>
        </div>
        <div class="workbench-inspector" id="bib-detail"></div>
      </div>
      <div id="bib-status" role="status"></div>
      <div class="workbench-foot">
        <button class="btn-subtle" id="bib-open-src">${t('bib.openSource')}</button>
        <button class="btn-subtle" id="bib-undo" hidden>${t('menuUndo')}</button>
        <div class="bib-footer-controls">
          <select class="settings-select" id="bib-form" aria-label="${t('citation.form')}"></select>
          <input class="settings-search" id="bib-pages" aria-label="${t('citation.pages')}" placeholder="${t('citation.pages')}" />
          <button class="btn-subtle" id="bib-close">${t('diagClose')}</button>
          <button class="btn-save" id="bib-insert-cite">${t('bib.insert')}</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'bib-dlg-title');
  const el = <T extends HTMLElement = HTMLElement>(sel: string) => qs<T>(modal.box, sel);
  const listEl = el('#bib-list'), detailEl = el('#bib-detail'), statusEl = el('#bib-status'), pathLbl = el('#bib-path-lbl');
  const filePicker = el<HTMLSelectElement>('#bib-source'), form = el<HTMLSelectElement>('#bib-form');
  const pages = el<HTMLInputElement>('#bib-pages'), insert = el<HTMLButtonElement>('#bib-insert-cite'), clear = el('#bib-clear');
  const searchInput = el<HTMLInputElement>('#bib-search');
  const undo = el<HTMLButtonElement>('#bib-undo');
  form.onchange = () => { pages.hidden = isBib || citationWithoutPages(form.value); };
  for (const option of forms) form.add(new Option(option.label, option.value));
  if (isBib) {
    form.hidden = pages.hidden = insert.hidden = true;
    modal.box.classList.add('bib-only');
  }

  function editable(): boolean {
    if (busy || !modal.isOpen()) return false;
    if (opts.isBibDirty(bibPath)) { statusEl.textContent = t('bib.manager.dirty'); return false; }
    if (!bibPath || !bibReadOk) { statusEl.textContent = t('bib.bibliographyNotLoadedWrite'); return false; }
    return true;
  }

  async function verify(selected: Map<string, string>, proposed?: BibEntry[], ids = new Set<string>()) {
    const expected = proposed ? new Map<string, string>() : new Map(stamps);
    if (!proposed && bibSha256 && !expected.has(bibPath)) expected.set(bibPath, bibSha256);
    const issue = await checkLibraries(files, selected, ids, async path => {
      if (!modal.isOpen()) return null;
      if (proposed && path === bibPath) return { entries: proposed };
      if (opts.isBibDirty(path)) {
        const content = opts.readOpenBib?.(path);
        return content === undefined ? null : { content };
      }
      const rd = await bridge.invoke<{ content: string; sha256: string }>('file.read', { path }).catch(() => null);
      return rd?.sha256 ? { content: rd.content, sha: rd.sha256 } : null;
    }, expected);
    if (!modal.isOpen()) return false;
    if (!issue) return true;
    statusEl.textContent = issue.problem === 'duplicate' ? t('bib.manager.duplicateKey', { key: issue.key }) :
      issue.problem === 'identity' ? t('bib.manager.idConflict') :
        issue.problem === 'stale' ? t('bib.bibliographyChangedOnDisk') : t('bib.manager.incomplete');
    return false;
  }

  async function insertKeys(extra?: string) {
    if (isBib || busy || !modal.isOpen()) return;
    if (dirty) { statusEl.textContent = t('bib.manager.keepFields'); return; }
    const selected = new Map(checked);
    if (extra) selected.set(extra, bibPath);
    if (!selected.size && entries[selectedIdx]) selected.set(entries[selectedIdx].key, bibPath);
    const latex = buildCitation([...selected.keys()], form.value, pages.hidden ? '' : pages.value);
    if (!latex) { statusEl.textContent = t('citation.bad'); return; }
    lock(true);
    try { if (!await verify(selected)) return; }
    finally { lock(false); }
    if (!opts.onInsertCite(latex)) { statusEl.textContent = t('bib.manager.stale'); return; }
    modal.close();
  }

  function updateButtons() {
    clear.hidden = !checked.size;
    insert.disabled = !checked.size && !entries[selectedIdx];
    insert.textContent = checked.size ? t('bib.manager.insertMany', { count: checked.size }) : t('bib.insert');
    insert.title = [...checked.keys()].join(', ') || entries[selectedIdx]?.key || '';
  }

  function lock(state: boolean) {
    busy = state;
    modal.box.inert = state;
    modal.box.setAttribute('aria-busy', String(state));
  }

  async function saveBib(next: string, restoring = false): Promise<boolean> {
    if (!editable()) return false;
    const parsed = scanBibliography(next);
    if (!parsed.complete) { statusEl.textContent = t('bib.manager.unsafe'); return false; }
    if (next === bibContent) { statusEl.textContent = t('bib.noChanges'); return false; }
    lock(true);
    try {
      if (!restoring) {
        const changed = parsed.entries.filter((entry, i) => entry.raw !== entries[i]?.raw);
        if (!await verify(new Map(changed.map(e => [e.key, bibPath])), parsed.entries, new Set(changed.flatMap(identifiers)))) return false;
        if (opts.isBibDirty(bibPath)) { statusEl.textContent = t('bib.manager.dirty'); return false; }
      }
      const wr = await bridge.invoke<{ ok?: boolean; conflict?: boolean; sha256?: string; stat?: {mtimeMs?: number} }>('file.write', {
        path: bibPath, content: next, expectedSha256: bibSha256 || '__ABSENT__', preserveBom: bibHasBom,
      }).catch(() => null);
      if (!wr?.ok || !wr.sha256) {
        statusEl.textContent = t(wr?.conflict ? 'bib.bibliographyChangedOnDisk' : 'bib.failedToSaveBibliography');
        return false;
      }
      opts.onSaved(bibPath, wr.sha256, wr.stat?.mtimeMs);
      if (!modal.isOpen()) return false;
      inverse = bibSha256 ? bibliographyInverse(bibContent, next) : undefined;
      undone = restoring && !undone;
      undo.hidden = !inverse;
      undo.textContent = t(undone ? 'menuRedo' : 'menuUndo');
      bibSha256 = wr.sha256;
      if (stamps.has(bibPath)) stamps.set(bibPath, bibSha256);
      bibContent = next;
      dirty = false;
      entries = parsed.entries;
      selectedIdx = Math.min(selectedIdx, entries.length - 1);
      if (restoring) { checked.clear(); stamps.clear(); statusEl.textContent = ''; }
      render();
      return true;
    } finally { lock(false); }
  }

  undo.onclick = () => {
    if (!inverse || dirty || !editable()) return;
    const { from, to, text } = inverse;
    void saveBib(bibContent.slice(0, from) + text + bibContent.slice(to), true);
  };

  async function appendEntryChecked(rawBlock: string, remote = false): Promise<string | null> {
    if (!editable()) return null;
    if (remote) rawBlock = prepareFetchedRecord(rawBlock) || '';
    const { complete, entries: parsed } = scanBibliography(rawBlock);
    if (!complete || !parsed.length) {
      statusEl.textContent = t('bib.noValidBibtexEntries'); return null;
    }
    const keys = new Set(entries.map(e => e.key.toLowerCase()));
    const ids = new Set(entries.flatMap(identifiers));
    for (const e of parsed) {
      const key = e.key.toLowerCase();
      if (keys.has(key)) { statusEl.textContent = t('bib.keyAlreadyExists', { key: e.key }); return null; }
      keys.add(key);
      for (const id of new Set(identifiers(e))) {
        if (ids.has(id)) { statusEl.textContent = t('bib.manager.idConflict'); return null; }
        ids.add(id);
      }
    }
    const eol = bibContent.includes('\r\n') ? '\r\n' : '\n';
    const block = rawBlock.trim().replace(/\r?\n/g, eol);
    const separator = !bibContent ? '' : bibContent.endsWith('\n') ? eol : eol + eol;
    if (!await saveBib(bibContent + separator + block + eol)) return null;
    selectedIdx = entries.length - 1;
    render();
    const file = bibPath.split(/[\\/]/).pop() || 'references.bib';
    statusEl.textContent = parsed.length === 1 ? t('bib.importedEntryOne', { file }) : t('bib.importedEntries', { count: parsed.length, file });
    return parsed[0].key;
  }

  function findExistingMatch(rawBlock: string) {
    const parsed = parseBibEntries(rawBlock)[0];
    if (!parsed) return;
    const matches = entries.filter(e => hasSameIdentity(e, parsed) ||
      (!identifiers(parsed).length && e.key === parsed.key && e.fields.title && e.fields.title === parsed.fields.title));
    return matches.length === 1 ? matches[0] : undefined;
  }

  function renderList() {
    const fragment = document.createDocumentFragment(), q = searchQ.trim().toLowerCase();
    const id = parseIdentifier(searchQ.trim());
    if (id) {
      const b = document.createElement('button');
      b.className = 'sidebar-item bib-card';
      b.textContent = t('bib.fetchBibtex') + ' · ' + (id.kind === 'arxiv' ? id.id : id.doi);
      b.onclick = () => void openLookupView(searchQ.trim(), true);
      fragment.append(b);
    }
    let shown = 0;
    for (const [idx, e] of entries.entries()) {
      const f = e.fields;
      if (q && ![e.key, f.title, f.author, f.year, f.doi, f.eprint].some(v => v && v.toLowerCase().includes(q))) continue;
      if (shown >= limit) {
        const next = document.createElement('button');
        next.className = 'btn-subtle';
        next.textContent = t('bib.manager.next');
        next.onclick = () => { limit += 80; renderList(); };
        fragment.append(next);
        break;
      }
      shown++;
      const row = document.createElement('div');
      row.className = 'bib-entry' + (idx === selectedIdx ? ' active' : '');
      if (!isBib) {
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = checked.get(e.key) === bibPath;
        check.setAttribute('aria-label', t('bib.manager.mark', { key: e.key }));
        check.onchange = () => {
          statusEl.textContent = '';
          if (check.checked) {
            if (checked.has(e.key)) { check.checked = false; statusEl.textContent = t('bib.manager.duplicateKey', { key: e.key }); return; }
            if (checked.size >= 128) { check.checked = false; statusEl.textContent = t('citation.bad'); return; }
            checked.set(e.key, bibPath);
            if (bibSha256) stamps.set(bibPath, bibSha256);
          } else {
            checked.delete(e.key);
            if (![...checked.values()].includes(bibPath)) stamps.delete(bibPath);
          }
          updateButtons();
        };
        row.append(check);
      }
      const b = document.createElement('button');
      b.className = 'bib-card';
      b.innerHTML = `<strong>${escHtml(e.key)}</strong> <span>${escHtml(f.year || f.date || e.type)}</span>
        <small>${escHtml(f.title || t('bib.untitled'))}</small>`;
      b.title = f.title || e.key;
      b.onclick = () => {
        if (dirty) { statusEl.textContent = t('bib.manager.keepFields'); return; }
        selectedIdx = idx;
        listEl.querySelector('.active')?.classList.remove('active');
        row.classList.add('active');
        statusEl.textContent = '';
        updateButtons();
        renderDetail(e);
      };
      row.append(b);
      fragment.append(row);
    }
    if (!shown && !id) fragment.append(t('bib.noEntries'));
    listEl.replaceChildren(fragment);
    updateButtons();
  }

  async function applyFields(cur: BibEntry, updates: Record<string, string>) {
    if (!editable() || entries[selectedIdx] !== cur) return;
    if (!Object.keys(updates).length) { statusEl.textContent = t('bib.noChanges'); return; }
    const merged = { ...cur, fields: { ...cur.fields, ...updates } };
    const oldIds = identifiers(cur), newIds = identifiers(merged).filter(id => !oldIds.includes(id));
    if (newIds.length && entries.some(e => e !== cur && identifiers(e).some(id => newIds.includes(id)))) {
      statusEl.textContent = t('bib.manager.idConflict'); return;
    }
    const next = patchBibEntryInSource(bibContent, cur, updates);
    if (next === bibContent) { statusEl.textContent = t('bib.manager.complex'); return; }
    if (await saveBib(next)) statusEl.textContent = t('bib.updated', { key: cur.key });
  }

  async function proposeRefresh(cur: BibEntry, identifier: string) {
    if (dirty) { statusEl.textContent = t('bib.manager.keepFields'); return; }
    if (!editable()) return;
    const seq = ++lookupSeq;
    statusEl.textContent = t('bib.manager.loadingMeta');
    const result = await lookupBibtexByIdentifier(identifier).catch(() => null);
    if (seq !== lookupSeq || entries[selectedIdx] !== cur || !modal.isOpen() || dirty || busy) return;
    if (!result?.ok || !result.bibtex) { statusEl.textContent = t('bib.lookupFailedCheckNetwork'); return; }
    const updates = metadataProposal(cur, result.bibtex);
    if (!updates) { statusEl.textContent = t('bib.manager.unsafeMeta'); return; }
    if (!Object.keys(updates).length) { statusEl.textContent = t('bib.noChanges'); return; }
    statusEl.textContent = '';
    detailEl.innerHTML = `<strong>${t('bib.manager.previewMeta', { key: escHtml(cur.key) })}</strong>
      <div class="bib-changes">${Object.entries(updates).map(([name, value]) => `
        <label><input type="checkbox" ${cur.fields[name] ? '' : 'checked'} data-name="${name}"><span>${fieldLabel(name)}</span>
          <div><s>${escHtml(cur.fields[name] || '')}</s>${escHtml(value)}</div></label>`).join('')}</div>
      <div class="bib-actions">
        <button class="btn-subtle" id="bib-back">${t('bib.manager.discard')}</button>
        <button class="btn-save" id="bib-apply-meta">${t('citation.apply')}</button>
      </div>`;
    el('#bib-back').onclick = () => renderDetail(cur);
    el('#bib-apply-meta').onclick = () => {
      const chosen: Record<string, string> = {};
      for (const box of detailEl.querySelectorAll<HTMLInputElement>('input:checked')) chosen[box.dataset.name!] = updates[box.dataset.name!];
      void applyFields(cur, chosen);
    };
  }

  function renderDetail(cur?: BibEntry) {
    lookupSeq++;
    detailEl.scrollTop = 0;
    detailEl.replaceChildren();
    if (!cur) return;
    const identifier = idForLookup(cur);
    const fields = ['title', 'author', cur.fields.journaltitle ? 'journaltitle' : 'journal', 'booktitle', 'year', 'volume', 'pages', 'doi', 'url'];
    detailEl.innerHTML = `<div class="bib-detail-title"><strong>${escHtml(cur.key)}</strong>
      <button class="btn-subtle" id="bib-rename-key">${t('bib.manager.rename')}</button></div>
      ${fields.map(name => `<label class="bib-field">
        <span title="${name}">${fieldLabel(name)}</span>
        ${/[\r\n]/.test(cur.fields[name] || '') ? `<textarea readonly class="settings-search bib-f" rows="2" data-field="${name}"></textarea>` :
          `<input class="settings-search bib-f" data-field="${name}"/>`}
      </label>`).join('')}
      <div class="bib-actions">
        ${identifier ? `<button class="btn-subtle" id="bib-refresh">${t('bib.manager.refresh')}</button>` : ''}
        <button class="btn-subtle" id="bib-discard" hidden>${t('bib.manager.discard')}</button>
        <button class="btn-save" id="bib-save-fields" hidden>${t('menuSave')}</button>
      </div>`;
    const updates = new Map<string, string>();
    for (const inp of detailEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.bib-f')) {
      const name = inp.dataset.field!;
      inp.value = cur.fields[name] || '';
      if (inp.readOnly || !bibReadOk || cur.expressions?.has(name)) {
        inp.readOnly = true;
        inp.title = t('bib.manager.readOnly');
        continue;
      }
      const baseline = inp.value;
      inp.oninput = () => {
        lookupSeq++;
        statusEl.textContent = '';
        if (inp.value === baseline) updates.delete(name);
        else updates.set(name, inp.value);
        dirty = updates.size > 0;
        el('#bib-discard').hidden = !dirty;
        el('#bib-save-fields').hidden = !dirty;
        filePicker.disabled = dirty;
      };
    }
    if (identifier) {
      const refresh = el('#bib-refresh');
      refresh.title = identifier;
      refresh.onclick = () => void proposeRefresh(cur, identifier);
    }
    el('#bib-save-fields').onclick = () => void applyFields(cur, Object.fromEntries(updates));
    el('#bib-discard').onclick = () => {
      dirty = false;
      filePicker.disabled = false;
      statusEl.textContent = '';
      renderDetail(cur);
    };
    const rename = el('#bib-rename-key');
    rename.hidden = isBib || !opts.currentFilePath;
    rename.onclick = async () => {
      if (!editable() || entries[selectedIdx] !== cur) return;
      lookupSeq++;
      lock(true);
      try {
        if (await opts.onRenameKey(bibPath, cur.key, bibContent)) modal.close();
      } finally { lock(false); }
    };
  }

  function render() {
    filePicker.disabled = dirty;
    renderList();
    renderDetail(entries[selectedIdx]);
  }

  async function loadBib(path: string) {
    if (busy || dirty || !modal.isOpen()) return;
    if (path && !/\.bib$/i.test(path)) { statusEl.textContent = t('bib.manager.wrongFile'); return; }
    const mySeq = ++loadSeq;
    lookupSeq++;
    // An absent guessed references.bib is not a dependency when a user
    // explicitly chooses a different library in an unlinked document.
    if (!declared && !isBib && path && path !== bibPath && !bibSha256 && bibReadOk && !entries.length &&
        files.length === 1 && files[0] === bibPath) files.length = 0;
    if (path && !files.includes(path)) files.push(path);
    bibPath = path;
    bibSha256 = bibContent = searchQ = searchInput.value = statusEl.textContent = '';
    bibHasBom = bibReadOk = false;
    entries = []; selectedIdx = -1; limit = 80;
    inverse = undefined; undo.hidden = true;
    pathLbl.textContent = path ? path.split(/[\\/]/).pop() || path : t('bib.noBibLinked');
    pathLbl.title = path;
    filePicker.replaceChildren(...files.map(f => new Option(f.startsWith(opts.docDir) ? f.slice(opts.docDir.length).replace(/^[\\/]/, '') || f : f, f)));
    filePicker.value = path;
    pathLbl.hidden = files.length > 1;
    filePicker.hidden = files.length < 2;
    filePicker.title = path;
    render();
    if (!path || !bridge.isNative) return;
    try {
      const unsaved = opts.isBibDirty(path) ? opts.readOpenBib?.(path) : undefined;
      const rd = unsaved !== undefined ? { content: unsaved, sha256: '', hasBom: false }
        : await bridge.invoke<{ content: string; sha256?: string; hasBom?: boolean }>('file.read', { path });
      if (mySeq !== loadSeq) return;
      bibContent = rd.content;
      bibSha256 = rd.sha256 || '';
      bibHasBom = Boolean(rd.hasBom);
      const parsed = scanBibliography(bibContent);
      entries = parsed.entries;
      const keys = new Set<string>();
      const repeated = entries.find(e => {
        const key = e.key.toLowerCase();
        if (keys.has(key)) return true;
        keys.add(key); return false;
      });
      bibReadOk = parsed.complete && !!bibSha256 && !opts.isBibDirty(path) && !repeated && !/[\0\ufffd]/.test(bibContent);
      if (repeated) statusEl.textContent = t('bib.manager.duplicateKey', { key: repeated.key });
      else if (opts.isBibDirty(path)) statusEl.textContent = t('bib.manager.dirty');
      else if (!bibReadOk) statusEl.textContent = t('bib.manager.unsafe');
      if (entries.length) selectedIdx = 0;
    } catch {
      if (mySeq !== loadSeq) return;
      const st = await bridge.invoke<{ exists?: boolean }>('file.stat', { path }).catch(() => null);
      if (mySeq !== loadSeq) return;
      bibReadOk = st?.exists === false;
      if (!bibReadOk) statusEl.textContent = t('bib.failedToReadExisting');
    }
    render();
  }

  const mountCards = (box: Element, items: { title: string; meta: string; rawBib: string }[]) => {
    box.innerHTML = '';
    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'wb-card';
      card.innerHTML = `<div style="font-weight:500;font-size:12.5px">${escHtml(it.title)}</div><div style="font-size:11.5px;color:var(--ink-muted);margin:3px 0">${escHtml(it.meta)}</div><div style="display:flex;gap:6px"><button class="btn-subtle" data-act="add" style="height:24px;font-size:12px">${t('bib.import')}</button><button class="btn-save" data-act="cite" style="height:24px;font-size:12px">${t('bib.importCite')}</button></div>`;
      card.querySelector('[data-act="add"]')!.addEventListener('click', () => { void appendEntryChecked(it.rawBib, true); });
      card.querySelector('[data-act="cite"]')!.addEventListener('click', async () => {
        const existing = findExistingMatch(it.rawBib);
        if (existing) { insertKeys(existing.key); return; }
        const addedKey = await appendEntryChecked(it.rawBib, true);
        if (addedKey) { insertKeys(addedKey); }
      });
      box.appendChild(card);
    }
  };

  const openLookupView = async (initialQuery = '', autoRun = false) => {
    if (dirty || !modal.isOpen()) return;
    lookupSeq++;
    detailEl.innerHTML = `<div class="settings-group-title" style="margin-top:0">${t('bib.doiArxivTitleLookup')}</div>
      <div style="display:flex;gap:8px"><input class="settings-search" id="bd-q" value="${escHtml(initialQuery)}" placeholder="${t('bib.arxivIdDoiOr')}" /><button class="btn-save" id="bd-run">${t('bib.search')}</button></div>
      <div id="bd-res" style="margin-top:10px;display:flex;flex-direction:column;gap:8px;overflow:auto"></div>`;
    const inputEl = qs<HTMLInputElement>(detailEl, '#bd-q');
    const box = qs(detailEl, '#bd-res');

    const runLookup = async () => {
      const q = inputEl.value.trim();
      if (!q) return;
      const mySeq = ++lookupSeq;
      const parsedId = parseIdentifier(q);
      if (parsedId) {
        const srcLabel = parsedId.kind === 'arxiv' ? 'arXiv' : 'Crossref / DOI';
        box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.querying', { srcLabel })}</span>`;
        const res = await lookupBibtexByIdentifier(q);
        if (mySeq !== lookupSeq || !box.isConnected) return;
        if (res.ok && res.bibtex) {
          const existing = findExistingMatch(res.bibtex);
          const metaParts = [res.authors, res.year, res.source === 'arxiv' ? 'arXiv' : 'Crossref'].filter(Boolean);
          box.innerHTML = `
            ${res.title ? `<div style="font-weight:600;font-size:13px">${escHtml(res.title)}</div>` : ''}
            ${metaParts.length ? `<div style="font-size:11.8px;color:var(--ink-muted)">${escHtml(metaParts.join(' · '))}</div>` : ''}
            <pre class="wb-code-preview">${escHtml(res.bibtex)}</pre>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${existing
                ? `<button class="btn-save" id="bd-cite-existing">${t('bib.insertExisting', { v0: escHtml(existing.key) })}</button>`
                : `<button class="btn-subtle" id="bd-add-one">${t('bib.appendToBib')}</button><button class="btn-save" id="bd-add-cite">${t('bib.appendInsert')}</button>`}
            </div>`;
          const citeExistingBtn = box.querySelector('#bd-cite-existing');
          if (citeExistingBtn && existing) {
            citeExistingBtn.addEventListener('click', () => { insertKeys(existing.key); });
          } else {
            qs(box, '#bd-add-one').addEventListener('click', () => { void appendEntryChecked(res.bibtex!, true); });
            qs(box, '#bd-add-cite').addEventListener('click', async () => {
              const addedKey = await appendEntryChecked(res.bibtex!, true);
              if (addedKey) { insertKeys(addedKey); }
            });
          }
          return;
        }
        if (parsedId.kind === 'arxiv') {
          box.innerHTML = `<span style="color:var(--accent-danger);font-size:12px">${t('bib.arxivLookupFailedCheck')}</span>`;
          return;
        }
      }

      box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.queryingCrossref')}</span>`;
      const path = `/works?rows=5&query=${encodeURIComponent(q)}`;
      const r = await bridge.invoke<{ ok: boolean; body: string }>('bib.http', {
        target: 'crossref', path, method: 'GET', accept: 'application/json',
        url: `https://api.crossref.org${path}`, headers: { Accept: 'application/json' },
      }).catch(() => ({ ok: false, body: '' }));
      if (mySeq !== lookupSeq || !box.isConnected) return;
      if (!r.ok) { box.innerHTML = `<span style="color:var(--accent-danger);font-size:12px">${t('bib.lookupFailedCheckNetwork')}</span>`; return; }
      try {
        const items = JSON.parse(r.body)?.message?.items || [];
        mountCards(box, items.map((it: any) => {
          const title = it.title?.[0] || t('bib.untitled'), authors = formatAuthors(it.author), year = it.issued?.['date-parts']?.[0]?.[0] || '', doi = it.DOI || '';
          const key = `${(it.author?.[0]?.family || 'Ref').replace(/[^a-zA-Z]/g, '')}${year}`;
          return { title, meta: `${authors} (${year}) · ${doi}`, rawBib: `@article{${key},\n  title = {${title}},\n  author = {${authors}},\n  year = {${year}},\n  doi = {${doi}}\n}` };
        }));
      } catch { box.innerHTML = `<span style="color:var(--accent-danger);font-size:12px">${t('bib.failedToParseResponse')}</span>`; }
    };

    qs(detailEl, '#bd-run').addEventListener('click', () => void runLookup());
    inputEl.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); void runLookup(); } });
    if (autoRun && initialQuery.trim()) void runLookup();
    else inputEl.focus();
  };

  searchInput.addEventListener('input', (ev) => { searchQ = searchInput.value; limit = 80; listEl.scrollTop = 0; renderList(); });
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && parseIdentifier(searchInput.value.trim())) {
      ev.preventDefault();
      void openLookupView(searchInput.value.trim(), true);
    }
  });
  qs(modal.box, '#bib-add-new').addEventListener('click', () => {
    detailEl.innerHTML = `
      <div class="settings-group-title" style="margin-top:0">${t('bib.newEntry')}</div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.type')}</span><select class="settings-select" id="bn-type"><option value="article">${t('bib.manager.article')}</option><option value="inproceedings">${t('bib.manager.inproceedings')}</option><option value="book">${t('bib.manager.book')}</option><option value="misc">${t('bib.manager.misc')}</option></select></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.citeKey')}</span><input class="settings-search" id="bn-key" placeholder="${t('bib.manager.keyHint')}" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('beamer.title')}</span><input class="settings-search" id="bn-title" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('beamer.author')}</span><input class="settings-search" id="bn-author" placeholder="${t('bib.manager.authorHint')}" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.year')}</span><input class="settings-search" id="bn-year" value="${new Date().getFullYear()}" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.manager.doi')}</span><input class="settings-search" id="bn-doi" /></div>
      <button class="btn-save" id="bn-commit" style="margin-top:8px">${t('bib.add')}</button>`;
    qs(detailEl, '#bn-commit').addEventListener('click', async () => {
      const val = (id: string) => qs<HTMLInputElement>(detailEl, id).value.trim();
      const key = val('#bn-key');
      if (!validKey.test(key)) { statusEl.textContent = t('bib.enterACiteKey'); return; }
      const doi = val('#bn-doi');
      if (!['#bn-title', '#bn-author', '#bn-year', '#bn-doi'].every(id => validFieldValue(val(id)))) {
        statusEl.textContent = t('bib.noValidBibtexEntries'); return;
      }
      await appendEntryChecked(`@${qs<HTMLSelectElement>(detailEl, '#bn-type').value}{${key},\n  title = {${val('#bn-title')}},\n  author = {${val('#bn-author')}},\n  year = {${val('#bn-year')}}${doi ? `,\n  doi = {${doi}}` : ''}\n}`);
    });
  });

  qs(modal.box, '#bib-import-raw').addEventListener('click', () => {
    detailEl.innerHTML = `<div class="settings-group-title" style="margin-top:0">${t('bib.importBibtex')}</div>
      <textarea id="bi-raw" style="width:100%;height:260px;border:1px solid var(--border-strong);border-radius:7px;padding:10px;font-family:var(--editor-font);font-size:12.5px" placeholder="${t('bib.manager.rawHint')}"></textarea>
      <button class="btn-save" id="bi-go" style="margin-top:8px">${t('bib.import')}</button>`;
    qs(detailEl, '#bi-go').addEventListener('click', () => {
      const raw = qs<HTMLTextAreaElement>(detailEl, '#bi-raw').value.trim();
      if (parseIdentifier(raw)) {
        void openLookupView(raw, true);
        return;
      }
      void appendEntryChecked(raw);
    });
  });

  qs(modal.box, '#bib-doi').addEventListener('click', () => void openLookupView('', false));

  qs(modal.box, '#bib-zotero').addEventListener('click', () => {
    detailEl.innerHTML = `<div class="settings-group-title" style="margin-top:0">${t('bib.manager.zotero')}</div>
      <div style="display:flex;gap:8px"><input class="settings-search" id="bz-q" placeholder="${t('bib.searchZotero')}" /><button class="btn-save" id="bz-run">${t('bib.search2')}</button></div>
      <div id="bz-res" style="margin-top:10px;display:flex;flex-direction:column;gap:8px"></div>`;
    qs(detailEl, '#bz-run').addEventListener('click', async () => {
      const q = qs<HTMLInputElement>(detailEl, '#bz-q').value.trim(), box = qs(detailEl, '#bz-res');
      if (!q) return;
      const seq = ++lookupSeq;
      box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.connectingToLocalBetter')}</span>`;
      const r = await bridge.invoke<{ ok: boolean; body: string }>('bib.http', {
        target: 'zotero', path: '/better-bibtex/json-rpc', method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'item.search', params: [q], id: 1 }), accept: 'application/json',
      }).catch(() => ({ ok: false, body: '' }));
      if (seq !== lookupSeq || !box.isConnected) return;
      if (!r.ok) { box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.zoteroBetterBibtexNot')}</span>`; return; }
      try {
        const res = JSON.parse(r.body)?.result || [];
        mountCards(box, res.slice(0, 8).map((it: any) => {
          const key = it.citekey || `Zot${Date.now()}`, title = it.title || t('bib.untitled'), authors = formatAuthors(it.author), year = it.issued?.['date-parts']?.[0]?.[0] || '';
          return { title, meta: `${key} · ${authors}`, rawBib: `@article{${key},\n  title = {${title}},\n  author = {${authors}},\n  year = {${year}}\n}` };
        }));
      } catch { box.innerHTML = `<span style="color:var(--accent-danger);font-size:12px">${t('bib.failedToParseBetter')}</span>`; }
    });
  });

  qs(modal.box, '#bib-link-file').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
    if (picked?.path) await loadBib(picked.path);
  });
  const close = () => {
    if (busy) return;
    if (dirty) { statusEl.textContent = t('bib.manager.keepFields'); return; }
    modal.close();
  };
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 ||
      Array.from(document.querySelectorAll('body > .modal-backdrop.visible')).at(-1) !== modal.backdrop) return;
    event.preventDefault(); event.stopImmediatePropagation();
    close();
  }, { capture: true, signal: dismiss.signal });
  modal.backdrop.addEventListener('mousedown', event => { if (event.target === modal.backdrop) close(); });
  qs(modal.box, '#bib-close').addEventListener('click', close);
  qs(modal.box, '#bib-open-src').addEventListener('click', () => { if (bibPath) { modal.close(); opts.onOpenBibInEditor(bibPath); } });
  clear.onclick = () => { checked.clear(); stamps.clear(); renderList(); };
  filePicker.onchange = () => void loadBib(filePicker.value);
  insert.onclick = () => insertKeys();
  pages.onkeydown = ev => {
    if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); insertKeys(); }
  };
  modal.box.addEventListener('click', ev => {
    const trigger = (ev.target as HTMLElement).closest('button');
    if (!trigger) return;
    if (dirty && !trigger.matches('#bib-save-fields,#bib-discard,#bib-close,#bib-clear')) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      statusEl.textContent = t('bib.manager.keepFields');
      return;
    }
    if (trigger.closest('.wb-toolbar')) { lookupSeq++; statusEl.textContent = ''; }
  }, true);
  void loadBib(bibPath);
}
