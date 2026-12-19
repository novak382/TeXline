import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

export interface FigureEntry {
  srcPath: string;
  relPath?: string;
  caption: string;
  trim: string;
  needsImport: boolean;
}

export interface ParsedFigureLayout {
  entries: FigureEntry[];
  mainCaption: string;
  mainLabel: string;
}

export function parseExistingFigureEnv(src: string): ParsedFigureLayout {
  const entries: FigureEntry[] = [];
  const subRe = /\\begin\{subfigure\}(?:\[[^\]]*\])?\{[^}]*\}([\s\S]*?)\\end\{subfigure\}/g;
  const subMatches = Array.from(src.matchAll(subRe));
  const outerSrc = src.replace(subRe, '');
  const mainCaption = /\\caption\{([^}]*)\}/.exec(outerSrc)?.[1] || '';
  const mainLabel = /\\label\{([^}]*)\}/.exec(outerSrc)?.[1] || '';

  if (subMatches.length) {
    for (const sm of subMatches) {
      const body = sm[1];
      const inc = /\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/.exec(body);
      if (!inc) continue;
      const subCap = /\\caption\{([^}]*)\}/.exec(body)?.[1] || '';
      entries.push({
        srcPath: inc[2],
        relPath: inc[2],
        caption: subCap,
        trim: /trim\s*=\s*([^,\]]+)/.exec(inc[1] || '')?.[1]?.trim() || '',
        needsImport: false,
      });
    }
  } else {
    for (const m of src.matchAll(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/g)) {
      entries.push({
        srcPath: m[2],
        relPath: m[2],
        caption: '',
        trim: /trim\s*=\s*([^,\]]+)/.exec(m[1] || '')?.[1]?.trim() || '',
        needsImport: false,
      });
    }
  }
  return { entries, mainCaption, mainLabel };
}

export function buildMultiFigureLatex(opts: {
  entries: FigureEntry[];
  columns: number;
  uniformWidth: number;
  mainCaption: string;
  mainLabel: string;
}): string {
  const cols = Number.isFinite(opts.columns) ? Math.max(1, Math.min(4, Math.round(opts.columns))) : 2;
  const width = Number.isFinite(opts.uniformWidth) ? Math.max(0.15, Math.min(1, opts.uniformWidth)) : 0.48;
  const lines = ['\\begin{figure}[htbp]', '  \\centering'];
  if (opts.entries.length === 1 && !opts.entries[0].caption) {
    const e0 = opts.entries[0];
    const rel = (e0.relPath || e0.srcPath).replace(/\\/g, '/');
    lines.push(`  \\includegraphics[width=${width}\\linewidth${e0.trim ? `,trim=${e0.trim},clip` : ''}]{${rel}}`);
  } else {
    opts.entries.forEach((e, idx) => {
      const rel = (e.relPath || e.srcPath).replace(/\\/g, '/');
      lines.push(
        `  \\begin{subfigure}[b]{${width}\\linewidth}`,
        '    \\centering',
        `    \\includegraphics[width=\\linewidth${e.trim ? `,trim=${e.trim},clip` : ''}]{${rel}}`,
      );
      if (e.caption) lines.push(`    \\caption{${e.caption}}`);
      lines.push('  \\end{subfigure}');
      if (idx < opts.entries.length - 1) lines.push((idx + 1) % cols === 0 ? '  \\par\\medskip' : '  \\hfill');
    });
  }
  if (opts.mainCaption) lines.push(`  \\caption{${opts.mainCaption}}`);
  if (opts.mainLabel) lines.push(`  \\label{${opts.mainLabel}}`);
  lines.push('\\end{figure}\n');
  return lines.join('\n');
}

export function openMultiFigureWorkbench(opts: { docDir: string; existingSource?: string; onApply: (latex: string) => void }): void {
  const initial = opts.existingSource ? parseExistingFigureEnv(opts.existingSource) : null;
  const entries: FigureEntry[] = initial ? initial.entries : [];
  let columns = 2;
  let uniformWidth = 0.48;
  let mainCaption = initial?.mainCaption || '';
  let mainLabel = initial?.mainLabel || '';
  let selectedIdx = 0;

  const { box, close } = mountModal({
    html: `<div class="wb-header"><strong class="wb-header-title">${L('多图排版', 'Figure Layout')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="fig-add">${L('添加图片…', 'Add Images…')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:16px"><div id="fig-grid" class="fig-preview-grid"></div></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${L('整体排版', 'Layout')}</div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${L('列数', 'Columns')}</span><input type="number" id="fig-cols" class="settings-num" min="1" max="4" value="${columns}" /></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${L('子图宽', 'Width')}</span><div class="settings-field-controls"><input type="number" id="fig-width" class="settings-num" min="0.15" max="1" step="0.02" value="${uniformWidth}" /><span style="font-size:11.5px;color:var(--ink-muted)">\\linewidth</span></div></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${L('总标题', 'Caption')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="fig-mcap" value="${escHtml(mainCaption)}" /></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 64px">${L('标签', 'Label')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="fig-mlbl" value="${escHtml(mainLabel)}" placeholder="fig:comparison" /></div>
          </div>
          <div class="wb-section"><div class="wb-section-title">${L('选中图片', 'Selected')}</div><div id="fig-sel-panel" style="display:flex;flex-direction:column;gap:8px"></div></div>
        </div>
      </div>
      <div class="workbench-foot"><span></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="fig-cancel">${L('取消', 'Cancel')}</button><button class="btn-save" id="fig-apply">${L('应用', 'Apply')}</button></div></div>`,
  });

  const gridEl = qs(box, '#fig-grid');
  const selPanel = qs(box, '#fig-sel-panel');

  const render = () => {
    gridEl.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    gridEl.textContent = '';
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'wb-empty';
      empty.style.gridColumn = '1/-1';
      empty.style.padding = '42px';
      empty.textContent = L('暂无图片', 'No images');
      gridEl.appendChild(empty);
    }

    const capNodes: HTMLElement[] = [];
    entries.forEach((e, idx) => {
      const card = document.createElement('div');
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
      card.onclick = () => { selectedIdx = idx; render(); };
      gridEl.appendChild(card);
    });

    const cur = entries[selectedIdx];
    selPanel.textContent = '';
    if (!cur) {
      const emptySel = document.createElement('span');
      emptySel.style.fontSize = '12px';
      emptySel.style.color = 'var(--ink-muted)';
      emptySel.textContent = L('未选中图片', 'No image selected');
      selPanel.appendChild(emptySel);
      return;
    }

    const mkField = (labelText: string, id: string, value: string, placeholder = ''): HTMLInputElement => {
      const row = document.createElement('div');
      row.className = 'settings-field-row';
      const lbl = document.createElement('span');
      lbl.className = 'settings-field-label';
      lbl.style.width = '68px';
      lbl.style.flexBasis = '68px';
      lbl.textContent = labelText;
      const inp = document.createElement('input');
      inp.className = 'settings-search';
      inp.id = id;
      inp.value = value;
      if (placeholder) inp.placeholder = placeholder;
      row.append(lbl, inp);
      selPanel.appendChild(row);
      return inp;
    };

    const capInp = mkField(L('子图标题', 'Subcaption'), 'fs-cap', cur.caption);
    const trimInp = mkField(L('裁剪', 'Trim'), 'fs-trim', cur.trim, L('左 下 右 上', 'l b r t'));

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
    const prevBtn = mkBtn('fs-prev', L('前移', 'Move Left'));
    const nextBtn = mkBtn('fs-next', L('后移', 'Move Right'));
    const delBtn = mkBtn('fs-del', L('移除', 'Remove'), true);
    btnRow.append(prevBtn, nextBtn, delBtn);
    selPanel.appendChild(btnRow);

    const curName = cur.srcPath.split(/[\\/]/).pop() || cur.srcPath;
    capInp.oninput = () => {
      cur.caption = capInp.value;
      const node = capNodes[selectedIdx];
      if (node) node.textContent = cur.caption || curName;
    };
    trimInp.oninput = () => { cur.trim = trimInp.value; };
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

  qs(box, '#fig-add').onclick = async () => {
    for (const p of (await bridge.invoke<string[]>('file.pickImages').catch(() => [])) || []) {
      if (entries.length < 24) entries.push({ srcPath: p, caption: '', trim: '', needsImport: true });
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
  qs<HTMLInputElement>(box, '#fig-mcap').oninput = (e) => { mainCaption = (e.target as HTMLInputElement).value; };
  qs<HTMLInputElement>(box, '#fig-mlbl').oninput = (e) => { mainLabel = (e.target as HTMLInputElement).value; };
  qs(box, '#fig-cancel').onclick = close;
  qs(box, '#fig-apply').onclick = async () => {
    if (!entries.length) { close(); return; }
    for (const e of entries) {
      if (e.needsImport && opts.docDir) {
        const res = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', { docDir: opts.docDir, srcFile: e.srcPath });
        e.relPath = (res?.ok && res.relPath ? res.relPath : e.srcPath).replace(/\\/g, '/');
      } else if (!e.relPath) {
        e.relPath = e.srcPath.replace(/\\/g, '/');
      }
    }
    opts.onApply(buildMultiFigureLatex({ entries, columns, uniformWidth, mainCaption, mainLabel }));
    close();
  };
  render();
}
