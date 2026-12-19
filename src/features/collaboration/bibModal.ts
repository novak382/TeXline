import { joinPlatformPath } from '../../bridge/platform';
import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { lookupBibtexByIdentifier, parseIdentifier } from './bibLookup';

export interface BibEntry {
  type: string;
  key: string;
  startOffset: number;
  endOffset: number;
  raw: string;
  fields: Record<string, string>;
}

export function parseBibEntries(raw: string): BibEntry[] {
  const entries: BibEntry[] = [];
  const headRe = /@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = headRe.exec(raw)) !== null) {
    const type = m[1].toLowerCase();
    if (type === 'string' || type === 'preamble' || type === 'comment') continue;
    let depth = 1, i = m.index + m[0].length;
    while (i < raw.length && depth > 0) { if (raw[i] === '{') depth++; else if (raw[i] === '}') depth--; i++; }
    if (depth !== 0) break;
    const body = raw.slice(m.index + m[0].length, i - 1);
    const fields: Record<string, string> = {};
    for (const fm of body.matchAll(/([a-zA-Z0-9_-]+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|"([^"]*)"|([a-zA-Z0-9_]+))/g)) {
      fields[fm[1].toLowerCase()] = (fm[2] ?? fm[3] ?? fm[4] ?? '').trim();
    }
    entries.push({ type, key: m[2].trim(), startOffset: m.index, endOffset: i, raw: raw.slice(m.index, i), fields });
    headRe.lastIndex = i;
  }
  return entries;
}

export function patchBibEntryInSource(fullBib: string, entry: BibEntry, updatedFields: Record<string, string>): string {
  let block = entry.raw;
  for (const [k, val] of Object.entries(updatedFields)) {
    const keyRe = new RegExp(`(\\b${k}\\s*=\\s*)(?:\\{(?:[^{}]|\\{[^{}]*\\})*\\}|"[^"]*"|[a-zA-Z0-9_]+)`, 'i');
    if (keyRe.test(block)) block = block.replace(keyRe, `$1{${val}}`);
    else if (val.trim()) {
      const last = block.lastIndexOf('}');
      if (last > 0) {
        const pre = block.slice(0, last).trimEnd();
        block = `${pre}${pre.endsWith(',') || pre.endsWith('{') ? '' : ','}\n  ${k} = {${val}}\n}`;
      }
    }
  }
  return fullBib.slice(0, entry.startOffset) + block + fullBib.slice(entry.endOffset);
}

const formatAuthors = (authors: { family?: string; given?: string }[] | undefined): string =>
  (authors || []).map((a) => `${a.family || ''}, ${a.given || ''}`).join(' and ');

export function openBibliographyModal(opts: {
  docDir: string;
  currentTex: string;
  onInsertCite: (key: string) => void;
  onOpenBibInEditor: (bibPath: string) => void;
}): void {
  let bibPath = '';
  let bibContent = '';
  let bibSha256 = '';
  let bibHasBom = false;
  let bibReadOk = false;
  let entries: BibEntry[] = [];
  let selectedIdx = -1;
  let searchQ = '';

  const refM = /\\(?:bibliography|addbibresource)\{([^}]+)\}/.exec(opts.currentTex);
  if (refM && opts.docDir) {
    const first = refM[1].split(',')[0].trim();
    bibPath = joinPlatformPath(opts.docDir, first.endsWith('.bib') ? first : first + '.bib');
  } else if (opts.docDir) bibPath = joinPlatformPath(opts.docDir, 'references.bib');

  const modal = mountModal({
    boxStyle: 'width:880px;height:600px',
    html: `
      <div class="wb-header">
        <div style="display:flex;align-items:center;gap:8px;min-width:0"><strong class="wb-header-title" id="bib-dlg-title">${t('bib.bibliography')}</strong><span id="bib-path-lbl" style="font-size:11.5px;color:var(--ink-muted)"></span></div>
        <div class="wb-toolbar">
          <button class="btn-subtle" id="bib-add-new">${t('beamer.new')}</button><button class="btn-subtle" id="bib-import-raw">${t('bib.import')}</button>
          <button class="btn-subtle" id="bib-doi">${t('bib.doiArxiv')}</button><button class="btn-subtle" id="bib-zotero">Zotero</button>
          <button class="btn-subtle" id="bib-link-file">${t('bib.linkBib')}</button>
        </div>
      </div>
      <div class="wb-split list-detail">
        <div style="border-right:1px solid var(--border);display:flex;flex-direction:column;min-height:0;background:var(--bg-chrome)">
          <div style="padding:8px"><input class="settings-search" style="padding-left:10px;height:30px" id="bib-search" placeholder="${t('bib.searchOrPasteDoi')}" /></div>
          <div id="bib-list" style="flex:1;overflow-y:auto;padding:0 6px 10px"></div>
        </div>
        <div class="workbench-inspector" style="width:auto;border-left:0" id="bib-detail"></div>
      </div>
      <div class="workbench-foot">
        <span id="bib-status" style="font-size:12px;color:var(--ink-secondary)"></span>
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="bib-open-src">${t('bib.openSource')}</button><button class="btn-subtle" id="bib-close">${t('diagClose')}</button>
          <button class="btn-save" id="bib-insert-cite">${t('bib.insert')}</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'bib-dlg-title');
  const listEl = qs(modal.box, '#bib-list'), detailEl = qs(modal.box, '#bib-detail'), statusEl = qs(modal.box, '#bib-status'), pathLbl = qs(modal.box, '#bib-path-lbl');

  const saveBib = async (next: string): Promise<boolean> => {
    if (!bibPath || !bibReadOk) {
      statusEl.textContent = t('bib.bibliographyNotLoadedWrite');
      return false;
    }
    const wr = await bridge.invoke<{ ok?: boolean; conflict?: boolean; sha256?: string }>('file.write', {
      path: bibPath, content: next, expectedSha256: bibSha256 || '__ABSENT__', preserveBom: bibHasBom,
    }).catch(() => ({ ok: false, conflict: false, sha256: '' }));
    if (wr?.conflict) {
      statusEl.textContent = t('bib.bibliographyChangedOnDisk');
      return false;
    }
    if (!wr?.ok) {
      statusEl.textContent = t('bib.failedToSaveBibliography');
      return false;
    }
    bibSha256 = wr.sha256 || bibSha256;
    bibContent = next;
    entries = parseBibEntries(bibContent);
    render();
    return true;
  };

  const appendEntryChecked = async (rawBlock: string): Promise<string | null> => {
    if (!bibReadOk) { statusEl.textContent = t('bib.bibliographyReadFailedImport'); return null; }
    const parsed = parseBibEntries(rawBlock);
    if (!parsed.length) { statusEl.textContent = t('bib.noValidBibtexEntries'); return null; }
    const keys = new Set(entries.map((e) => e.key.toLowerCase()));
    const dois = new Set(entries.map((e) => (e.fields.doi || '').toLowerCase()).filter(Boolean));
    for (const pe of parsed) {
      if (keys.has(pe.key.toLowerCase())) { statusEl.textContent = t('bib.keyAlreadyExists', { key: pe.key }); return null; }
      if (pe.fields.doi && dois.has(pe.fields.doi.toLowerCase())) { statusEl.textContent = t('bib.duplicateDoi', { doi: pe.fields.doi }); return null; }
    }
    if (!(await saveBib(`${bibContent.trimEnd() ? bibContent.trimEnd() + '\n\n' : ''}${rawBlock.trim()}\n`))) return null;
    selectedIdx = entries.length - 1;
    render();
    const bibFile = bibPath.split(/[\\/]/).pop() || 'references.bib';
    statusEl.textContent = parsed.length === 1
      ? t('bib.importedEntryOne', { file: bibFile })
      : t('bib.importedEntries', { count: parsed.length, file: bibFile });
    return parsed[0].key;
  };

  const findExistingMatch = (rawBlock: string): BibEntry | null => {
    const parsed = parseBibEntries(rawBlock)[0];
    if (!parsed) return null;
    const keyLow = parsed.key.toLowerCase();
    const doiLow = (parsed.fields.doi || '').toLowerCase();
    const eprintLow = (parsed.fields.eprint || '').toLowerCase();
    return entries.find((e) =>
      e.key.toLowerCase() === keyLow
      || (doiLow && (e.fields.doi || '').toLowerCase() === doiLow)
      || (eprintLow && (e.fields.eprint || '').toLowerCase() === eprintLow),
    ) || null;
  };

  const render = () => {
    listEl.innerHTML = '';
    const rawQ = searchQ.trim();
    const detectedId = parseIdentifier(rawQ);
    if (detectedId) {
      const fetchBtn = document.createElement('button');
      fetchBtn.className = 'sidebar-item';
      fetchBtn.style.whiteSpace = 'normal';
      const tag = detectedId.kind === 'arxiv' ? `arXiv:${detectedId.id}` : detectedId.doi;
      fetchBtn.innerHTML = `<div style="font-weight:600;font-size:12.5px;color:var(--accent)">${t('bib.fetchBibtex')}</div><div style="font-size:11.8px;color:var(--ink-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(tag)}</div>`;
      fetchBtn.addEventListener('click', () => void openLookupView(rawQ, true));
      listEl.appendChild(fetchBtn);
    }
    const q = rawQ.toLowerCase();
    const filtered = entries.filter((e) => !q || e.key.toLowerCase().includes(q) || (e.fields.title || '').toLowerCase().includes(q) || (e.fields.author || '').toLowerCase().includes(q) || (e.fields.year || '').includes(q) || (e.fields.doi || '').toLowerCase().includes(q) || (e.fields.eprint || '').toLowerCase().includes(q));
    if (!filtered.length && !detectedId) listEl.innerHTML = `<div style="padding:14px;font-size:12px;color:var(--ink-muted)">${t('bib.noEntries')}</div>`;
    for (const e of filtered) {
      const idx = entries.indexOf(e);
      const b = document.createElement('button');
      b.className = `sidebar-item${idx === selectedIdx ? ' active' : ''}`;
      b.style.whiteSpace = 'normal';
      b.innerHTML = `<div style="font-weight:600;font-size:12.5px">${escHtml(e.key)} <span style="font-weight:400;color:var(--ink-muted)">(${escHtml(e.fields.year || e.type)})</span></div><div style="font-size:11.8px;color:var(--ink-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(e.fields.title || t('bib.untitled'))}</div>`;
      b.addEventListener('click', () => { selectedIdx = idx; render(); });
      listEl.appendChild(b);
    }
    const cur = entries[selectedIdx];
    if (!cur) { detailEl.innerHTML = ''; return; }
    detailEl.innerHTML = `
      <div style="font-size:13px;font-weight:600;margin-bottom:6px">@${escHtml(cur.type)}{${escHtml(cur.key)}}</div>
      ${['title', 'author', 'journal', 'booktitle', 'year', 'volume', 'pages', 'doi', 'url'].map((f) =>
        `<div class="settings-field-row" style="margin-bottom:6px"><span class="settings-field-label" style="width:74px;flex-basis:74px">${f}</span><input class="settings-search bib-f" data-field="${f}" value="${escHtml(cur.fields[f] || '')}" style="height:29px" /></div>`
      ).join('')}
      <div style="display:flex;gap:8px;margin-top:8px"><button class="btn-save" id="bib-save-fields">${t('menuSave')}</button></div>`;
    qs(detailEl, '#bib-save-fields').addEventListener('click', async () => {
      const next: Record<string, string> = {};
      detailEl.querySelectorAll<HTMLInputElement>('.bib-f').forEach((inp) => { if (inp.value !== (cur.fields[inp.dataset.field!] || '')) next[inp.dataset.field!] = inp.value; });
      if (!Object.keys(next).length) { statusEl.textContent = t('bib.noChanges'); return; }
      if (await saveBib(patchBibEntryInSource(bibContent, cur, next))) statusEl.textContent = t('bib.updated', { key: cur.key });
    });
  };

  const loadBib = async (p: string) => {
    bibPath = p; bibSha256 = ''; bibHasBom = false; bibReadOk = false;
    pathLbl.textContent = p ? p.split(/[\\/]/).pop() || p : t('bib.noBibLinked');
    if (!p || !bridge.isNative) { bibContent = ''; entries = []; render(); return; }
    try {
      const rd = await bridge.invoke<{ content: string; sha256?: string; hasBom?: boolean }>('file.read', { path: p });
      bibContent = rd.content || '';
      bibSha256 = rd.sha256 || '';
      bibHasBom = Boolean(rd.hasBom);
      bibReadOk = true;
      entries = parseBibEntries(bibContent);
      if (entries.length && selectedIdx < 0) selectedIdx = 0;
    } catch {
      bibContent = ''; entries = [];
      const st = await bridge.invoke<{ exists?: boolean }>('file.stat', { path: p }).catch(() => ({ exists: true }));
      if (st?.exists === false) {
        bibReadOk = true;
        bibSha256 = '';
      } else {
        bibReadOk = false;
        statusEl.textContent = t('bib.failedToReadExisting');
      }
    }
    render();
  };

  const mountCards = (box: Element, items: { title: string; meta: string; rawBib: string }[]) => {
    box.innerHTML = '';
    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'wb-card';
      card.innerHTML = `<div style="font-weight:500;font-size:12.5px">${escHtml(it.title)}</div><div style="font-size:11.5px;color:var(--ink-muted);margin:3px 0">${escHtml(it.meta)}</div><div style="display:flex;gap:6px"><button class="btn-subtle" data-act="add" style="height:24px;font-size:12px">${t('bib.import')}</button><button class="btn-save" data-act="cite" style="height:24px;font-size:12px">${t('bib.importCite')}</button></div>`;
      card.querySelector('[data-act="add"]')!.addEventListener('click', () => { void appendEntryChecked(it.rawBib); });
      card.querySelector('[data-act="cite"]')!.addEventListener('click', async () => {
        const existing = findExistingMatch(it.rawBib);
        if (existing) { opts.onInsertCite(existing.key); modal.close(); return; }
        const addedKey = await appendEntryChecked(it.rawBib);
        if (addedKey) { opts.onInsertCite(addedKey); modal.close(); }
      });
      box.appendChild(card);
    }
  };

  let lookupSeq = 0;
  const openLookupView = async (initialQuery = '', autoRun = false) => {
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
            citeExistingBtn.addEventListener('click', () => { opts.onInsertCite(existing.key); modal.close(); });
          } else {
            qs(box, '#bd-add-one').addEventListener('click', () => { void appendEntryChecked(res.bibtex!); });
            qs(box, '#bd-add-cite').addEventListener('click', async () => {
              const addedKey = await appendEntryChecked(res.bibtex!);
              if (addedKey) { opts.onInsertCite(addedKey); modal.close(); }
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
          const title = it.title?.[0] || 'Untitled', authors = formatAuthors(it.author), year = it.issued?.['date-parts']?.[0]?.[0] || '', doi = it.DOI || '';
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

  const searchInput = qs<HTMLInputElement>(modal.box, '#bib-search');
  searchInput.addEventListener('input', (ev) => { searchQ = (ev.target as HTMLInputElement).value; render(); });
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && parseIdentifier(searchInput.value.trim())) {
      ev.preventDefault();
      void openLookupView(searchInput.value.trim(), true);
    }
  });
  searchInput.addEventListener('paste', (ev) => {
    const pasted = ev.clipboardData?.getData('text/plain')?.trim() || '';
    if (parseIdentifier(pasted)) {
      window.setTimeout(() => {
        if (parseIdentifier(searchInput.value.trim())) void openLookupView(searchInput.value.trim(), true);
      }, 0);
    }
  });
  qs(modal.box, '#bib-add-new').addEventListener('click', () => {
    detailEl.innerHTML = `
      <div class="settings-group-title" style="margin-top:0">${t('bib.newEntry')}</div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.type')}</span><select class="settings-select" id="bn-type"><option value="article">article</option><option value="inproceedings">inproceedings</option><option value="book">book</option><option value="misc">misc</option></select></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.citeKey')}</span><input class="settings-search" id="bn-key" placeholder="Smith2025Spectral" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('beamer.title')}</span><input class="settings-search" id="bn-title" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('beamer.author')}</span><input class="settings-search" id="bn-author" placeholder="Last, First and ..." /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">${t('bib.year')}</span><input class="settings-search" id="bn-year" value="2026" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:70px;flex-basis:70px">DOI</span><input class="settings-search" id="bn-doi" /></div>
      <button class="btn-save" id="bn-commit" style="margin-top:8px">${t('bib.add')}</button>`;
    qs(detailEl, '#bn-commit').addEventListener('click', async () => {
      const val = (id: string) => qs<HTMLInputElement>(detailEl, id).value.trim();
      const key = val('#bn-key');
      if (!key) { statusEl.textContent = t('bib.enterACiteKey'); return; }
      const doi = val('#bn-doi');
      await appendEntryChecked(`@${qs<HTMLSelectElement>(detailEl, '#bn-type').value}{${key},\n  title = {${val('#bn-title')}},\n  author = {${val('#bn-author')}},\n  year = {${val('#bn-year')}}${doi ? `,\n  doi = {${doi}}` : ''}\n}`);
    });
  });

  qs(modal.box, '#bib-import-raw').addEventListener('click', () => {
    detailEl.innerHTML = `<div class="settings-group-title" style="margin-top:0">${t('bib.importBibtex')}</div>
      <textarea id="bi-raw" style="width:100%;height:260px;border:1px solid var(--border-strong);border-radius:7px;padding:10px;font-family:var(--editor-font);font-size:12.5px" placeholder="@article{...} / DOI / arXiv"></textarea>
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
    detailEl.innerHTML = `<div class="settings-group-title" style="margin-top:0">Zotero</div>
      <div style="display:flex;gap:8px"><input class="settings-search" id="bz-q" placeholder="${t('bib.searchZotero')}" /><button class="btn-save" id="bz-run">${t('bib.search2')}</button></div>
      <div id="bz-res" style="margin-top:10px;display:flex;flex-direction:column;gap:8px"></div>`;
    qs(detailEl, '#bz-run').addEventListener('click', async () => {
      const q = qs<HTMLInputElement>(detailEl, '#bz-q').value.trim(), box = qs(detailEl, '#bz-res');
      if (!q) return;
      box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.connectingToLocalBetter')}</span>`;
      const r = await bridge.invoke<{ ok: boolean; body: string }>('bib.http', {
        target: 'zotero', path: '/better-bibtex/json-rpc', method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'item.search', params: [q], id: 1 }), accept: 'application/json',
      }).catch(() => ({ ok: false, body: '' }));
      if (!r.ok) { box.innerHTML = `<span style="color:var(--ink-muted);font-size:12px">${t('bib.zoteroBetterBibtexNot')}</span>`; return; }
      try {
        const res = JSON.parse(r.body)?.result || [];
        mountCards(box, res.slice(0, 8).map((it: any) => {
          const key = it.citekey || `Zot${Date.now()}`, title = it.title || 'Untitled', authors = formatAuthors(it.author), year = it.issued?.['date-parts']?.[0]?.[0] || '';
          return { title, meta: `${key} · ${authors}`, rawBib: `@article{${key},\n  title = {${title}},\n  author = {${authors}},\n  year = {${year}}\n}` };
        }));
      } catch { box.innerHTML = `<span style="color:var(--accent-danger);font-size:12px">${t('bib.failedToParseBetter')}</span>`; }
    });
  });

  qs(modal.box, '#bib-link-file').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
    if (picked?.path) await loadBib(picked.path);
  });
  qs(modal.box, '#bib-close').addEventListener('click', modal.close);
  qs(modal.box, '#bib-open-src').addEventListener('click', () => { if (bibPath) { modal.close(); opts.onOpenBibInEditor(bibPath); } });
  qs(modal.box, '#bib-insert-cite').addEventListener('click', () => { const cur = entries[selectedIdx]; if (cur) { opts.onInsertCite(cur.key); modal.close(); } });
  void loadBib(bibPath);
}
