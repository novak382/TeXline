import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

interface FigureEntry { srcPath: string; relPath?: string; caption: string; trim: string; needsImport: boolean; }

export function openMultiFigureWorkbench(opts: { docDir: string; existingSource?: string; onApply: (latex: string) => void }): void {
  const entries: FigureEntry[] = [];
  let columns = 2, uniformWidth = 0.48, mainCaption = '', mainLabel = '', selectedIdx = 0;
  if (opts.existingSource) {
    const subRe = /\\begin\{subfigure\}(?:\[[^\]]*\])?\{[^}]*\}([\s\S]*?)\\end\{subfigure\}/g;
    const subMatches = Array.from(opts.existingSource.matchAll(subRe));
    const outerSrc = opts.existingSource.replace(subRe, '');
    mainCaption = /\\caption\{([^}]*)\}/.exec(outerSrc)?.[1] || '';
    mainLabel = /\\label\{([^}]*)\}/.exec(outerSrc)?.[1] || '';
    if (subMatches.length) {
      for (const sm of subMatches) {
        const body = sm[1];
        const inc = /\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/.exec(body);
        if (!inc) continue;
        const subCap = /\\caption\{([^}]*)\}/.exec(body)?.[1] || '';
        entries.push({ srcPath: inc[2], relPath: inc[2], caption: subCap, trim: /trim\s*=\s*([^,\]]+)/.exec(inc[1] || '')?.[1]?.trim() || '', needsImport: false });
      }
    } else {
      for (const m of opts.existingSource.matchAll(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/g)) {
        entries.push({ srcPath: m[2], relPath: m[2], caption: '', trim: /trim\s*=\s*([^,\]]+)/.exec(m[1] || '')?.[1]?.trim() || '', needsImport: false });
      }
    }
  }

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

  const gridEl = qs(box, '#fig-grid'), selPanel = qs(box, '#fig-sel-panel');
  const render = () => {
    gridEl.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`; gridEl.innerHTML = '';
    if (!entries.length) gridEl.innerHTML = `<div class="wb-empty" style="grid-column:1/-1;padding:42px">${L('暂无图片', 'No images')}</div>`;
    entries.forEach((e, idx) => {
      const card = document.createElement('div'); card.className = `fig-card${idx === selectedIdx ? ' active' : ''}`;
      const abs = e.needsImport ? e.srcPath : (opts.docDir && !/^[a-zA-Z]:/.test(e.srcPath) ? `${opts.docDir}\\${e.srcPath.replace(/\//g, '\\')}` : e.srcPath);
      const name = e.srcPath.split(/[\\/]/).pop() || e.srcPath;
      card.innerHTML = `<div class="fig-thumb">${/\.(png|jpe?g|webp|svg)$/i.test(e.srcPath) ? `<img src="https://texline.asset/file?path=${encodeURIComponent(abs)}" />` : `<span>${escHtml(name)}</span>`}</div><div class="fig-cap">${escHtml(e.caption || name)}</div>`;
      card.onclick = () => { selectedIdx = idx; render(); };
      gridEl.appendChild(card);
    });
    const cur = entries[selectedIdx];
    if (!cur) { selPanel.innerHTML = `<span style="font-size:12px;color:var(--ink-muted)">${L('未选中图片', 'No image selected')}</span>`; return; }
    selPanel.innerHTML = `<div class="settings-field-row"><span class="settings-field-label" style="width:68px;flex-basis:68px">${L('子图标题', 'Subcaption')}</span><input class="settings-search" id="fs-cap" value="${escHtml(cur.caption)}" /></div>
      <div class="settings-field-row"><span class="settings-field-label" style="width:68px;flex-basis:68px">${L('裁剪', 'Trim')}</span><input class="settings-search" id="fs-trim" value="${escHtml(cur.trim)}" placeholder="${L('左 下 右 上', 'l b r t')}" /></div>
      <div style="display:flex;gap:6px"><button class="btn-subtle" id="fs-prev">${L('前移', 'Move Left')}</button><button class="btn-subtle" id="fs-next">${L('后移', 'Move Right')}</button><button class="btn-subtle" id="fs-del" style="color:var(--accent-danger)">${L('移除', 'Remove')}</button></div>`;
    qs<HTMLInputElement>(selPanel, '#fs-cap').oninput = (e) => { cur.caption = (e.target as HTMLInputElement).value; };
    qs<HTMLInputElement>(selPanel, '#fs-trim').oninput = (e) => { cur.trim = (e.target as HTMLInputElement).value; };
    qs(selPanel, '#fs-prev').onclick = () => { if (selectedIdx > 0) { [entries[selectedIdx - 1], entries[selectedIdx]] = [entries[selectedIdx], entries[selectedIdx - 1]]; selectedIdx--; render(); } };
    qs(selPanel, '#fs-next').onclick = () => { if (selectedIdx < entries.length - 1) { [entries[selectedIdx + 1], entries[selectedIdx]] = [entries[selectedIdx], entries[selectedIdx + 1]]; selectedIdx++; render(); } };
    qs(selPanel, '#fs-del').onclick = () => { entries.splice(selectedIdx, 1); selectedIdx = Math.max(0, selectedIdx - 1); render(); };
  };

  qs(box, '#fig-add').onclick = async () => {
    for (const p of (await bridge.invoke<string[]>('file.pickImages').catch(() => [])) || []) if (entries.length < 24) entries.push({ srcPath: p, caption: '', trim: '', needsImport: true });
    render();
  };
  qs<HTMLInputElement>(box, '#fig-cols').oninput = (e) => {
    columns = Math.max(1, Math.min(4, parseInt((e.target as HTMLInputElement).value, 10) || 2));
    uniformWidth = Math.round((0.96 / columns) * 100) / 100; qs<HTMLInputElement>(box, '#fig-width').value = String(uniformWidth); render();
  };
  qs<HTMLInputElement>(box, '#fig-width').oninput = (e) => { uniformWidth = Math.max(0.15, Math.min(1, parseFloat((e.target as HTMLInputElement).value) || 0.48)); };
  qs<HTMLInputElement>(box, '#fig-mcap').oninput = (e) => { mainCaption = (e.target as HTMLInputElement).value; };
  qs<HTMLInputElement>(box, '#fig-mlbl').oninput = (e) => { mainLabel = (e.target as HTMLInputElement).value; };
  qs(box, '#fig-cancel').onclick = close;
  qs(box, '#fig-apply').onclick = async () => {
    if (!entries.length) { close(); return; }
    for (const e of entries) {
      if (e.needsImport && opts.docDir) {
        const res = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', { docDir: opts.docDir, srcFile: e.srcPath });
        e.relPath = res?.ok && res.relPath ? res.relPath : e.srcPath.replace(/\\/g, '/');
      } else if (!e.relPath) e.relPath = e.srcPath.replace(/\\/g, '/');
    }
    const lines = ['\\begin{figure}[htbp]', '  \\centering'];
    if (entries.length === 1 && !entries[0].caption) {
      lines.push(`  \\includegraphics[width=${uniformWidth}\\linewidth${entries[0].trim ? `,trim=${entries[0].trim},clip` : ''}]{${entries[0].relPath}}`);
    } else {
      entries.forEach((e, idx) => {
        lines.push(`  \\begin{subfigure}[b]{${uniformWidth}\\linewidth}`, '    \\centering', `    \\includegraphics[width=\\linewidth${e.trim ? `,trim=${e.trim},clip` : ''}]{${e.relPath}}`);
        if (e.caption) lines.push(`    \\caption{${e.caption}}`);
        lines.push('  \\end{subfigure}');
        if (idx < entries.length - 1) lines.push((idx + 1) % columns === 0 ? '  \\par\\medskip' : '  \\hfill');
      });
    }
    if (mainCaption) lines.push(`  \\caption{${mainCaption}}`);
    if (mainLabel) lines.push(`  \\label{${mainLabel}}`);
    lines.push('\\end{figure}\n');
    opts.onApply(lines.join('\n')); close();
  };
  render();
}
