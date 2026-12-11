import { escHtml, mountModal, qs } from '../../ui/dom';
import { L, isEnUi } from '../../ui/i18n';

export function escapeLatexCell(raw: string): string {
  return raw.split(/(\$[^$]+\$)/g).map((seg) =>
    seg.startsWith('$') && seg.endsWith('$') && seg.length >= 2 ? seg
      : seg.replace(/\\/g, '\\textbackslash{}').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde{}').replace(/\^/g, '\\textasciicircum{}')
  ).join('');
}

export function parseSpreadsheetClipboard(plainText: string, htmlText = ''): string[][] | null {
  if (htmlText && /<table[\s>]/i.test(htmlText)) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const rows = Array.from(doc.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('th,td')).map((c) => (c.textContent || '').trim())).filter((r) => r.length > 0);
    if (rows.length >= 2 || (rows.length === 1 && rows[0].length >= 2)) return rows;
  }
  const lines = plainText.replace(/\r\n?/g, '\n').trim().split('\n');
  if (!lines.some((l) => l.includes('\t'))) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim())), maxCols = Math.max(...rows.map((r) => r.length));
  return maxCols < 2 ? null : rows.map((r) => [...r, ...Array(Math.max(0, maxCols - r.length)).fill('')]);
}

export function parseExistingTabular(src: string): { rows: string[][]; aligns: ('l' | 'c' | 'r')[]; booktabs: boolean; caption: string; label: string } | null {
  const m = /\\begin\{(tabular(?:\*|x)?)\}(?:\{[^}]*\})?\{([^}]+)\}([\s\S]*?)\\end\{\1\}/.exec(src);
  if (!m) return null;
  const rawSpec = m[2], body = m[3];
  const spec = rawSpec.replace(/[XxPpMmBb](?:\{[^}]*\})?/g, 'l').replace(/[^lcr]/gi, '').toLowerCase(), booktabs = /\\(?:toprule|midrule|bottomrule)/.test(body);
  const rows = body.replace(/\\(?:toprule|midrule|bottomrule|hline|cline\{[^}]*\})/g, '').trim().split(/\\\\(?:\[[^\]]*\])?/).map((r) => r.trim()).filter(Boolean)
    .map((r) => r.split(/(?<!\\)&/).map((c) => c.trim()));
  if (!rows.length) return null;
  const cols = Math.max(spec.length, ...rows.map((r) => r.length));
  return {
    rows: rows.map((r) => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]),
    aligns: Array.from({ length: cols }, (_, i) => (spec[i] === 'c' || spec[i] === 'r' ? spec[i] : 'l') as 'l' | 'c' | 'r'),
    booktabs, caption: /\\caption\{([^}]*)\}/.exec(src)?.[1] || '', label: /\\label\{([^}]*)\}/.exec(src)?.[1] || '',
  };
}

export function generateLatexTable(o: { rows: string[][]; aligns: ('l' | 'c' | 'r')[]; booktabs: boolean; wrapTableEnv: boolean; caption: string; label: string; escapeCells: boolean }): string {
  const fmt = (c: string) => (o.escapeCells ? escapeLatexCell(c) : c), ind = o.wrapTableEnv ? '  ' : '';
  const lines: string[] = [];
  if (o.wrapTableEnv) { lines.push('\\begin{table}[htbp]', '  \\centering'); if (o.caption) lines.push(`  \\caption{${o.caption}}`); if (o.label) lines.push(`  \\label{${o.label}}`); }
  lines.push(`${ind}\\begin{tabular}{${o.aligns.join('')}}`, `${ind}  ${o.booktabs ? '\\toprule' : '\\hline'}`);
  o.rows.forEach((row, r) => {
    lines.push(`${ind}  ${Array.from({ length: o.aligns.length }, (_, c) => fmt(row[c] ?? '')).join(' & ')} \\\\`);
    if (r === 0 && o.rows.length > 1) lines.push(`${ind}  ${o.booktabs ? '\\midrule' : '\\hline'}`);
  });
  lines.push(`${ind}  ${o.booktabs ? '\\bottomrule' : '\\hline'}`, `${ind}\\end{tabular}`);
  if (o.wrapTableEnv) lines.push('\\end{table}');
  return lines.join('\n') + '\n';
}

export function openTableWorkbench(opts: { existingSource?: string; initialRows?: string[][]; onApply: (latex: string) => void }): void {
  const parsed = opts.existingSource ? parseExistingTabular(opts.existingSource) : null;
  const parseFailed = Boolean(opts.existingSource && !parsed);
  let rows = parsed?.rows || opts.initialRows || (isEnUi() ? [['Method', 'Accuracy (%)', 'Time (s)'], ['Baseline', '91.4', '2.1'], ['Ours', '95.8', '1.4']] : [['方法', '精度 (%)', '耗时 (s)'], ['基线', '91.4', '2.1'], ['本文方法', '95.8', '1.4']]);
  let aligns: ('l' | 'c' | 'r')[] = parsed?.aligns || rows[0].map((_, i) => (i === 0 ? 'l' : 'c'));
  let booktabs = parsed ? parsed.booktabs : true, wrapTableEnv = parsed ? /\\begin\{table\}/.test(opts.existingSource || '') : true;
  let caption = parsed?.caption || '', label = parsed?.label || '', escapeCells = !parsed;
  const undoStack: string[] = [], pushUndo = () => { undoStack.push(JSON.stringify({ rows, aligns })); if (undoStack.length > 40) undoStack.shift(); };

  const { backdrop, box, close } = mountModal({
    html: `<div class="wb-header"><strong class="wb-header-title">${L('表格', 'Table')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="tb-paste">${L('粘贴表格', 'Paste')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-add-row">${L('+ 行', '+ Row')}</button><button class="btn-subtle" id="tb-del-row">${L('− 行', '− Row')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-add-col">${L('+ 列', '+ Col')}</button><button class="btn-subtle" id="tb-del-col">${L('− 列', '− Col')}</button><span class="studio-dock-sep" aria-hidden="true"></span><button class="btn-subtle" id="tb-undo">${L('撤销', 'Undo')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="align-items:stretch;justify-content:flex-start;padding:16px;gap:12px"><div id="tb-grid-wrap" class="wb-table-wrap"></div><pre id="tb-code-preview" class="wb-code-preview"></pre></div>
        <div class="workbench-inspector">
          <div class="wb-section"><div class="wb-section-title">${L('属性', 'Options')}</div><label class="toggle-row"><span>${L('三线表', 'Booktabs')}</span><input type="checkbox" id="tb-booktabs" ${booktabs ? 'checked' : ''} /></label><label class="toggle-row"><span>${L('table 环境', 'Table wrapper')}</span><input type="checkbox" id="tb-wrap" ${wrapTableEnv ? 'checked' : ''} /></label><label class="toggle-row"><span>${L('转义特殊字符', 'Escape specials')}</span><input type="checkbox" id="tb-escape" ${escapeCells ? 'checked' : ''} /></label></div>
          <div class="wb-section"><div class="wb-section-title">${L('标题与标签', 'Caption & Label')}</div><div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 54px">${L('标题', 'Caption')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="tb-cap" value="${escHtml(caption)}" placeholder="${L('表题', 'Table caption')}" /></div><div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 54px">${L('标签', 'Label')}</span><input class="settings-search" style="padding-left:10px;height:30px" id="tb-lbl" value="${escHtml(label)}" placeholder="tab:results" /></div></div>
          <div class="wb-section"><div class="wb-section-title">${L('列对齐', 'Alignment')}</div><div id="tb-align-row" style="display:flex;flex-wrap:wrap;gap:5px"></div></div>
        </div>
      </div>
      <div class="workbench-foot"><span style="font-size:12px;color:var(--accent-danger)">${parseFailed ? L('未能完整解析当前表格环境，已禁用直接覆写以保护原源码', 'Could not fully parse this table — overwrite disabled to protect source') : ''}</span><div style="display:flex;gap:8px"><button class="btn-subtle" id="tb-cancel">${L('取消', 'Cancel')}</button><button class="btn-save" id="tb-apply" ${parseFailed ? 'disabled' : ''}>${L('应用', 'Apply')}</button></div></div>`,
  });

  const gridWrap = qs(box, '#tb-grid-wrap'), codePrev = qs(box, '#tb-code-preview'), alignRow = qs(box, '#tb-align-row');
  const updatePreview = () => { codePrev.textContent = generateLatexTable({ rows, aligns, booktabs, wrapTableEnv, caption, label, escapeCells }); };
  const applyPaste = (parsedClip: string[][] | null) => {
    if (!parsedClip) return false;
    pushUndo(); rows = parsedClip; aligns = rows[0].map((_, i) => (i === 0 ? 'l' : 'c')); escapeCells = true;
    qs<HTMLInputElement>(box, '#tb-escape').checked = true; renderAll(); return true;
  };
  const renderAll = () => {
    const tbl = document.createElement('table'); tbl.className = 'wb-cell-table';
    rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((cell, c) => {
        const td = document.createElement(r === 0 ? 'th' : 'td'), inp = document.createElement('input');
        inp.value = cell; inp.style.textAlign = aligns[c] === 'r' ? 'right' : aligns[c] === 'c' ? 'center' : 'left';
        inp.oninput = () => { rows[r][c] = inp.value; updatePreview(); };
        td.appendChild(inp); tr.appendChild(td);
      });
      tbl.appendChild(tr);
    });
    gridWrap.innerHTML = ''; gridWrap.appendChild(tbl); alignRow.innerHTML = '';
    aligns.forEach((al, c) => {
      const b = document.createElement('button'); b.className = 'btn-subtle'; b.style.height = '26px';
      b.textContent = L(`列 ${c + 1}: ${al === 'l' ? '左' : al === 'c' ? '中' : '右'}`, `Col ${c + 1}: ${al === 'l' ? 'Left' : al === 'c' ? 'Center' : 'Right'}`);
      b.onclick = () => { pushUndo(); aligns[c] = al === 'l' ? 'c' : al === 'c' ? 'r' : 'l'; renderAll(); };
      alignRow.appendChild(b);
    });
    updatePreview();
  };

  qs(box, '#tb-add-row').onclick = () => { pushUndo(); rows.push(Array(aligns.length).fill('')); renderAll(); };
  qs(box, '#tb-del-row').onclick = () => { if (rows.length > 1) { pushUndo(); rows.pop(); renderAll(); } };
  qs(box, '#tb-add-col').onclick = () => { pushUndo(); aligns.push('c'); rows.forEach((r) => r.push('')); renderAll(); };
  qs(box, '#tb-del-col').onclick = () => { if (aligns.length > 1) { pushUndo(); aligns.pop(); rows.forEach((r) => r.pop()); renderAll(); } };
  qs(box, '#tb-undo').onclick = () => { const p = undoStack.pop(); if (p) { ({ rows, aligns } = JSON.parse(p)); renderAll(); } };
  qs(box, '#tb-paste').onclick = async () => { try { applyPaste(parseSpreadsheetClipboard(await navigator.clipboard.readText())); } catch {} };
  backdrop.addEventListener('paste', (ev) => { if (applyPaste(parseSpreadsheetClipboard(ev.clipboardData?.getData('text/plain') || '', ev.clipboardData?.getData('text/html') || ''))) ev.preventDefault(); });
  qs<HTMLInputElement>(box, '#tb-booktabs').onchange = (e) => { booktabs = (e.target as HTMLInputElement).checked; updatePreview(); };
  qs<HTMLInputElement>(box, '#tb-wrap').onchange = (e) => { wrapTableEnv = (e.target as HTMLInputElement).checked; updatePreview(); };
  qs<HTMLInputElement>(box, '#tb-escape').onchange = (e) => { escapeCells = (e.target as HTMLInputElement).checked; updatePreview(); };
  qs<HTMLInputElement>(box, '#tb-cap').oninput = (e) => { caption = (e.target as HTMLInputElement).value; updatePreview(); };
  qs<HTMLInputElement>(box, '#tb-lbl').oninput = (e) => { label = (e.target as HTMLInputElement).value; updatePreview(); };
  qs(box, '#tb-cancel').onclick = close;
  qs(box, '#tb-apply').onclick = () => { opts.onApply(generateLatexTable({ rows, aligns, booktabs, wrapTableEnv, caption, label, escapeCells })); close(); };
  renderAll();
}
