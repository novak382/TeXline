import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { mountFigureTex, type FigureTexHost } from './figureTex';
import { parseExistingFigureEnv, buildMultiFigureLatex, FigureEditError, type FigureEntry } from './figureSource';

export { parseExistingFigureEnv, buildMultiFigureLatex, isFigureSourceRange } from './figureSource';
export type { FigureEntry, ParsedFigureLayout } from './figureSource';

export function openMultiFigureWorkbench(opts: {
  docDir: string;
  existingSource?: string;
  preview?: FigureTexHost;
  current?: () => boolean;
  onApply: (latex: string) => void;
}): void {
  const initial = opts.existingSource === undefined ? null : parseExistingFigureEnv(opts.existingSource);
  const entries: FigureEntry[] = initial ? initial.entries : [];
  let columns = initial?.columns ?? 2;
  let uniformWidth = 0.48;
  let mainCaption = initial?.mainCaption || '';
  let mainLabel = initial?.mainLabel || '';
  let selectedIdx = 0;
  let working = false;
  let disposePreview: (() => void) | undefined;

  const { box, close, isOpen } = mountModal({
    onClose: () => disposePreview?.(),
    html: `<div class="wb-header"><strong class="wb-header-title">${t('figure.figureLayout')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="fig-add">${t('figure.addImages')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:16px"><div id="fig-grid" style="overflow:auto;align-content:start;padding:2px" class="fig-preview-grid"></div></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${t('figure.layout')}</div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${t('figure.columns')}</span><input type="number" id="fig-cols" class="settings-num" min="1" max="4" value="${columns}" /></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${t('figure.width')}</span><div class="settings-field-controls"><input type="number" id="fig-width" class="settings-num" min="0.15" max="1" step="0.02" value="${uniformWidth}" /><span style="font-size:11.5px;color:var(--ink-muted)">\\linewidth</span></div></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${t('figure.caption')}</span><textarea class="settings-search" rows="2" style="padding:6px 10px;height:50px;resize:vertical" id="fig-mcap"></textarea></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${t('comp.label')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="fig-mlbl" value="${escHtml(mainLabel)}" placeholder="fig:comparison" /></div>
          </div>
          <div class="wb-section"><div class="wb-section-title">${t('figure.selected')}</div><div id="fig-sel-panel" style="display:flex;flex-direction:column;gap:8px"></div></div>
        </div>
      </div>
      <div class="workbench-foot"><span id="fig-status" role="status"></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="fig-cancel">${t('setCancel')}</button><button class="btn-save" id="fig-apply">${t('beamer.apply')}</button></div></div>`,
  });

  box.classList.add('fig-studio');
  if (initial && !initial.readOnly) {
    box.classList.add('fig-existing');
    box.parentElement!.classList.add('fig-layer');
  }
  const gridEl = qs(box, '#fig-grid');
  const selPanel = qs(box, '#fig-sel-panel');
  const apply = qs<HTMLButtonElement>(box, '#fig-apply');
  const add = qs<HTMLButtonElement>(box, '#fig-add');
  const info = qs(box, '#fig-status');
  const width = qs<HTMLInputElement>(box, '#fig-width');
  const cols = qs<HTMLInputElement>(box, '#fig-cols');
  const mainInput = qs<HTMLTextAreaElement>(box, '#fig-mcap');
  mainInput.value = mainCaption;
  for (const field of box.querySelectorAll<HTMLElement>('.workbench-inspector input, .workbench-inspector textarea')) {
    const label = field.closest('.settings-field-row')?.querySelector('.settings-field-label');
    if (label?.textContent) field.setAttribute('aria-label', label.textContent);
    field.style.minWidth = '0';
  }
  const asSource = () => buildMultiFigureLatex({
    ...initial, entries, columns, uniformWidth, mainCaption, mainLabel,
    reflowColumns: initial && columns !== initial.columns ? columns : undefined,
  });
  const current = () => isOpen() && (opts.current?.() ?? true);
  const preview = () => {
    if (!current()) return null;
    if (initial?.readOnly) return opts.existingSource!;
    try { return entries.length ? asSource() : null; } catch { return null; }
  };
  disposePreview = mountFigureTex(box, opts.preview, preview);
  qs(box, '#fig-cancel').onclick = close;
  if (initial) {
    width.closest<HTMLElement>('.settings-field-row')!.style.display = 'none';
    if (!initial.canReflow) {
      cols.closest<HTMLElement>('.settings-field-row')!.style.display = 'none';
      add.style.display = 'none';
    }
  }
  if (initial?.readOnly) {
    qs<HTMLElement>(box, '.workbench-inspector').style.display = 'none';
    info.textContent = t('figure.readOnly');
    apply.disabled = true;
    const source = document.createElement('pre');
    source.className = 'wb-code-preview';
    source.style.overflowWrap = 'anywhere';
    source.textContent = opts.existingSource!;
    gridEl.append(source);
    return;
  }
  const canReflow = !initial || initial.canReflow;
  const canReorder = !initial || initial.canReorder;
  const canCaption = !initial || initial.mode === 'subfigure';

  const scaleGrid = () => {
    const widths = entries.map(e => /^\s*(0?\.\d+|1(?:\.0+)?)\\(line|text|column)width\s*$/.exec(e.width || ''));
    const sized = initial && widths.length === columns && widths.every(m => m && m[2] === widths[0]?.[2]);
    gridEl.style.gridTemplateColumns = sized
      ? widths.map(m => 'minmax(54px,' + Number(m![1]) + 'fr)').join(' ')
      : 'repeat(' + columns + ', minmax(0, 1fr))';
  };
  let dragging = -1;
  const render = (selectionOnly = false) => {
    add.disabled = entries.length >= 24;
    apply.disabled = !entries.length;
    scaleGrid();
    if (!selectionOnly) gridEl.textContent = '';
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'wb-empty';
      empty.style.gridColumn = '1/-1';
      empty.style.padding = '42px';
      empty.textContent = t('figure.noImages');
      gridEl.appendChild(empty);
    }

    const capNodes: HTMLElement[] = [];
    entries.forEach((e, idx) => {
      if (selectionOnly) {
        const card = gridEl.children[idx] as HTMLElement;
        card.classList.toggle('active', idx === selectedIdx);
        card.setAttribute('aria-pressed', String(idx === selectedIdx));
        capNodes.push(qs(card, '.fig-cap'));
        return;
      }
      const card = document.createElement('button');
      card.type = 'button';
      card.style.minWidth = '0';
      card.setAttribute('aria-pressed', String(idx === selectedIdx));
      card.className = `fig-card${idx === selectedIdx ? ' active' : ''}`;
      const abs = e.needsImport
        ? e.srcPath
        : (opts.docDir && !/^[a-zA-Z]:/.test(e.srcPath) ? `${opts.docDir}\\${e.srcPath.replace(/\//g, '\\')}` : e.srcPath);
      const name = e.srcPath.split(/[\\/]/).pop() || e.srcPath;

      const thumb = document.createElement('div');
      thumb.className = 'fig-thumb';
      if (/\.(png|jpe?g|webp|svg)$/i.test(e.srcPath)) {
        const img = document.createElement('img');
        img.src = `https://texline.asset/file?path=${encodeURIComponent(abs)}`;
        img.draggable = false;
        img.decoding = "async";
        img.alt = name;
        img.loading = 'lazy';
        thumb.appendChild(img);
      } else {
        const span = document.createElement('span');
        span.textContent = name;
        thumb.appendChild(span);
      }

      const cap = document.createElement('div');
      cap.className = 'fig-cap';
      cap.textContent = e.caption || name;
      capNodes.push(cap);

      card.append(thumb, cap);
      card.onclick = () => {
        if (idx !== selectedIdx) { selectedIdx = idx; render(true); }
      };
      cap.ondblclick = () => {
        const field = selPanel.querySelector<HTMLTextAreaElement>('#fs-cap');
        field?.focus();
        field?.select();
      };
      if (canReorder) {
        card.draggable = true;
        card.ondragstart = ev => {
          if (working || !ev.dataTransfer) { ev.preventDefault(); return; }
          dragging = idx;
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('application/x-texline-panel', String(idx));
        };
        card.ondragend = () => { dragging = -1; };
        card.ondragover = ev => {
          if (dragging < 0 || dragging === idx) return;
          ev.preventDefault();
          card.classList.add('fig-target');
        };
        card.ondragleave = () => card.classList.remove('fig-target');
        card.ondrop = ev => {
          ev.preventDefault();
          card.classList.remove('fig-target');
          const from = dragging;
          dragging = -1;
          if (from < 0 || from === idx || !current() || working ||
              ev.dataTransfer?.getData('application/x-texline-panel') !== String(from)) return;
          entries.splice(idx, 0, entries.splice(from, 1)[0]);
          selectedIdx = idx;
          gridEl.dispatchEvent(new Event('input', {bubbles:true}));
          render();
        };
      }
      gridEl.appendChild(card);
    });

    const cur = entries[selectedIdx];
    selPanel.textContent = '';
    if (!cur) {
      const emptySel = document.createElement('span');
      emptySel.style.fontSize = '12px';
      emptySel.style.color = 'var(--ink-muted)';
      emptySel.textContent = t('figure.noImageSelected');
      selPanel.appendChild(emptySel);
      return;
    }

    const mkField = (labelText: string, id: string, value: string, placeholder = '') => {
      const row = document.createElement('div');
      row.className = 'settings-field-row';
      const lbl = document.createElement('span');
      lbl.className = 'settings-field-label';
      lbl.style.flex = '0 0 64px';
      lbl.style.whiteSpace = 'nowrap';
      lbl.textContent = labelText;
      const inp = document.createElement(id === 'fs-cap' || /[\r\n]/.test(value) ? 'textarea' : 'input');
      inp.setAttribute('aria-label', labelText);
      inp.style.padding = '6px 10px';
      inp.style.minWidth = '0';
      inp.style.height = inp instanceof HTMLTextAreaElement ? '50px' : '30px';
      if (inp instanceof HTMLTextAreaElement) inp.style.resize = 'vertical';
      inp.className = 'settings-search';
      inp.id = id;
      inp.value = value;
      if (placeholder) inp.placeholder = placeholder;
      row.append(lbl, inp);
      selPanel.appendChild(row);
      return inp;
    };

    if (canCaption || cur.caption) {
      const capInp = mkField(t('figure.subcaption'), 'fs-cap', cur.caption);
      capInp.oninput = () => {
        cur.caption = capInp.value;
        const node = capNodes[selectedIdx];
        if (node) node.textContent = cur.caption || cur.srcPath.split(/[\\/]/).pop() || cur.srcPath;
      };
    }
    if (canCaption || cur.label) {
      const labelInp = mkField(t('comp.label'), 'fs-label', cur.label ?? '');
      labelInp.oninput = () => { cur.label = labelInp.value; };
    }
    if (initial) {
      const widthInp = mkField(t('figure.width'), 'fs-width', cur.width ?? '', '0.48\\linewidth');
      const simple = /^(\s*)(0?\.\d+|1(?:\.0+)?)(\\(?:line|text|column)width)(\s*)$/;
      const range = document.createElement('input');
      range.className = 'fig-scale';
      range.type = 'range';
      range.min = '0.01'; range.max = '1'; range.step = '0.01';
      range.setAttribute('aria-label', t('figure.width'));
      const sync = () => {
        const m = simple.exec(widthInp.value);
        range.hidden = !m || +m[2] < .01;
        if (m) range.value = m[2];
      };
      sync();
      widthInp.oninput = () => { cur.width = widthInp.value; sync(); scaleGrid(); };
      const original = widthInp.value;
      range.oninput = () => {
        const m = simple.exec(widthInp.value);
        if (!m) return;
        const start = simple.exec(original);
        widthInp.value = start && start[3] === m[3] && +start[2] === +range.value
          ? original : m[1] + (+range.value).toFixed(2) + m[3] + m[4];
        cur.width = widthInp.value;
        scaleGrid();
      };
      selPanel.append(range);
    }
    const trimInp = mkField(t('figure.trim'), 'fs-trim', cur.trim, t('figure.lBRT'));
    trimInp.readOnly = !!cur.cropLocked;
    if (trimInp.readOnly) trimInp.title = t('figure.cropInSource');
    trimInp.oninput = () => { cur.trim = trimInp.value; };

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = '6px';
    const mkBtn = (id: string, text: string, danger = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-subtle';
      b.id = id;
      b.textContent = text;
      if (danger) b.style.color = 'var(--accent-danger)';
      return b;
    };
    const prevBtn = mkBtn('fs-prev', t('figure.moveLeft'));
    const nextBtn = mkBtn('fs-next', t('figure.moveRight'));
    const replaceBtn = mkBtn('fs-replace', t('figure.replaceImage'));
    const delBtn = mkBtn('fs-del', t('profile.remove'), true);
    prevBtn.disabled = selectedIdx === 0;
    nextBtn.disabled = selectedIdx === entries.length - 1;
    delBtn.disabled = !!initial && entries.length === 1;
    btnRow.style.flexWrap = 'wrap';
    btnRow.append(replaceBtn);
    if (canReorder) btnRow.append(prevBtn, nextBtn);
    selPanel.appendChild(btnRow);
    const extra = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = t('figure.options');
    extra.append(summary);
    const label = selPanel.querySelector('#fs-label')?.parentElement;
    if (label) extra.append(label);
    extra.append(trimInp.parentElement!);
    if (canReflow) extra.append(delBtn);
    selPanel.append(extra);

    replaceBtn.onclick = async () => {
      const paths = await bridge.invoke<string[]>('file.pickImages').catch(() => []);
      if (!current() || working || entries[selectedIdx] !== cur || !paths?.length) return;
      if (paths.length !== 1) { info.textContent = t('figure.pickOne'); return; }
      info.textContent = '';
      cur.srcPath = paths[0];
      cur.relPath = undefined;
      cur.needsImport = true;
      render();
    };
    prevBtn.onclick = () => {
      if (selectedIdx > 0) {
        [entries[selectedIdx - 1], entries[selectedIdx]] = [entries[selectedIdx], entries[selectedIdx - 1]];
        selectedIdx--;
        render();
      }
    };
    nextBtn.onclick = () => {
      if (selectedIdx < entries.length - 1) {
        [entries[selectedIdx + 1], entries[selectedIdx]] = [entries[selectedIdx], entries[selectedIdx + 1]];
        selectedIdx++;
        render();
      }
    };
    delBtn.onclick = () => {
      entries.splice(selectedIdx, 1);
      selectedIdx = Math.max(0, selectedIdx - 1);
      render();
    };
  };

  add.onclick = async () => {
    for (const p of (await bridge.invoke<string[]>('file.pickImages').catch(() => [])) || []) {
      if (!current() || working || !canReflow) return;
      if (entries.length < 24) entries.push({ srcPath: p, caption: '', trim: '', needsImport: true, width: initial ? uniformWidth + '\\linewidth' : undefined });
    }
    render();
  };
  qs<HTMLInputElement>(box, '#fig-cols').oninput = (e) => {
    const v = parseInt((e.target as HTMLInputElement).value, 10);
    columns = Number.isFinite(v) ? Math.max(1, Math.min(4, v)) : 2;
    uniformWidth = Math.round((0.96 / columns) * 100) / 100;
    qs<HTMLInputElement>(box, '#fig-width').value = String(uniformWidth);
    render();
  };
  qs<HTMLInputElement>(box, '#fig-width').oninput = (e) => {
    const v = parseFloat((e.target as HTMLInputElement).value);
    uniformWidth = Number.isFinite(v) ? Math.max(0.15, Math.min(1, v)) : 0.48;
  };
  mainInput.oninput = () => { mainCaption = mainInput.value; };
  qs<HTMLInputElement>(box, '#fig-mlbl').oninput = (e) => { mainLabel = (e.target as HTMLInputElement).value; };
  const grid = qs(box, '.wb-split');
  const stale = () => {
    if (current()) return false;
    if (isOpen()) info.textContent = t('figure.stale');
    return true;
  };
  apply.onclick = async () => {
    if (working || stale() || !entries.length) return;
    working = true;
    grid.inert = add.disabled = apply.disabled = true;
    try {
      const beforeCopy = asSource();
      if (beforeCopy === opts.existingSource) { close(); return; }
      for (const e of entries) {
        if (e.needsImport && opts.docDir) {
          const res = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', { docDir: opts.docDir, srcFile: e.srcPath });
          if (stale()) return;
          if (!res?.ok || !res.relPath) throw new Error('Image copy failed');
          e.relPath = res.relPath.replace(/\\/g, '/');
          e.srcPath = e.relPath;
          e.needsImport = false;
        }
      }
      const result = asSource();
      if (stale()) return;
      if (result !== opts.existingSource) opts.onApply(result);
      close();
    } catch (err) {
      if (isOpen()) info.textContent = t(err instanceof FigureEditError ? 'figure.invalid' : 'figure.failed');
    } finally {
      working = false;
      grid.inert = add.disabled = apply.disabled = false;
      add.disabled = entries.length >= 24;
    }
  };
  render();
}
