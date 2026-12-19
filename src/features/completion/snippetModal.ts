import { CompletionController, UserSnippet, validateUserSnippet } from './completionEngine';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

function getExampleSnippets(): UserSnippet[] {
  return [
    { prefix: 'ff', body: '\\frac{${1:a}}{${2:b}}$0', description: L('分式', 'Fraction') },
    { prefix: 'ee', body: '\\begin{${1:align}}\n  $2\n\\end{$1}\n$0', description: L('联立环境', 'Aligned environment') },
    { prefix: 'bb', body: '\\textbf{${1:${TM_SELECTED_TEXT}}}$0', description: L('选区加粗', 'Bold selection') },
  ];
}

export function openSnippetManagerModal(ctrl: CompletionController, onClose: () => void): void {
  let list = ctrl.getSnippets(), editingIdx = -1;
  const { box, close } = mountModal({
    boxStyle: 'width:720px;height:540px', onClose,
    html: `<div class="wb-header"><strong class="wb-header-title">${L('用户代码片段', 'User Snippets')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="snip-add-examples">${L('填入示例', 'Add Examples')}</button></div></div>
      <div class="wb-split list-detail">
        <div style="border-right:1px solid var(--border);background:var(--bg-chrome);padding:8px;display:flex;flex-direction:column;gap:2px" id="snip-list"></div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:var(--bg-canvas)">
          <div class="wb-section">
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 68px">${L('前缀', 'Prefix')}</span><input class="settings-search" id="snip-prefix" placeholder="ff" style="padding-left:10px;height:30px" /></div>
            <div class="settings-field-row"><span class="settings-field-label" style="flex:0 0 68px">${L('说明', 'Label')}</span><input class="settings-search" id="snip-desc" placeholder="${L('说明', 'Description')}" style="padding-left:10px;height:30px" /></div>
          </div>
          <textarea id="snip-body" placeholder="\\frac{$1}{$2}$0" style="flex:1;min-height:170px;border:1px solid var(--border-strong);border-radius:8px;padding:10px;background:var(--bg-focus);font-family:var(--editor-font);font-size:13px;resize:none;outline:none"></textarea>
          <div id="snip-err" style="font-size:12px;color:var(--accent-danger);min-height:16px"></div>
          <div style="display:flex;gap:8px"><button class="btn-subtle" id="snip-new-item">${L('新建', 'New')}</button><button class="btn-subtle" id="snip-del-item" style="color:var(--accent-danger)">${L('删除', 'Delete')}</button><button class="btn-save" id="snip-save-item" style="margin-left:auto">${L('保存', 'Save')}</button></div>
        </div>
      </div>
      <div class="workbench-foot"><span style="font-size:12px;color:var(--ink-muted)" id="snip-count"></span><button class="btn-subtle" id="snip-close">${L('关闭', 'Close')}</button></div>`,
  });

  const listEl = qs(box, '#snip-list'), prefixEl = qs<HTMLInputElement>(box, '#snip-prefix'), descEl = qs<HTMLInputElement>(box, '#snip-desc');
  const bodyEl = qs<HTMLTextAreaElement>(box, '#snip-body'), errEl = qs(box, '#snip-err'), countEl = qs(box, '#snip-count');
  const addExBtn = qs<HTMLButtonElement>(box, '#snip-add-examples'), saveBtn = qs<HTMLButtonElement>(box, '#snip-save-item'), delBtn = qs<HTMLButtonElement>(box, '#snip-del-item');
  let ready = false;
  const setButtonsEnabled = (en: boolean) => { addExBtn.disabled = !en; saveBtn.disabled = !en; delBtn.disabled = !en; };
  setButtonsEnabled(false);

  const renderList = () => {
    listEl.innerHTML = ''; countEl.textContent = L(`共 ${list.length} / 128 条片段`, `${list.length} / 128 snippets`);
    if (!ready) { listEl.innerHTML = `<div style="padding:10px;font-size:12px;color:var(--ink-muted)">${L('正在读取片段…', 'Loading snippets…')}</div>`; return; }
    if (!list.length) listEl.innerHTML = `<div style="padding:10px;font-size:12px;color:var(--ink-muted)">${L('暂无自定义片段', 'No custom snippets')}</div>`;
    list.forEach((s, idx) => {
      const btn = document.createElement('button');
      btn.className = `settings-rail-btn${idx === editingIdx ? ' active' : ''}`;
      btn.innerHTML = `<div style="font-family:var(--editor-font);font-weight:600">${escHtml(s.prefix)}</div><div style="font-size:11.5px;color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(s.description || s.body)}</div>`;
      btn.onclick = () => { editingIdx = idx; prefixEl.value = s.prefix; descEl.value = s.description || ''; bodyEl.value = s.body; errEl.textContent = ''; renderList(); };
      listEl.appendChild(btn);
    });
  };
  const resetForm = () => { editingIdx = -1; prefixEl.value = ''; descEl.value = ''; bodyEl.value = ''; errEl.textContent = ''; renderList(); };

  qs(box, '#snip-new-item').onclick = resetForm;
  addExBtn.onclick = async () => {
    if (!ready) return;
    const existing = new Set(list.map((x) => x.prefix));
    for (const ex of getExampleSnippets()) if (!existing.has(ex.prefix) && list.length < 128) list.push({ ...ex });
    await ctrl.saveSnippets(list); renderList();
  };
  saveBtn.onclick = async () => {
    if (!ready) return;
    const cand: UserSnippet = { prefix: prefixEl.value.trim(), description: descEl.value.trim(), body: bodyEl.value };
    if (editingIdx === -1 && list.length >= 128) { errEl.textContent = L('最多保存 128 个片段', 'Up to 128 snippets allowed'); return; }
    const err = validateUserSnippet(cand, new Set(list.filter((_, i) => i !== editingIdx).map((x) => x.prefix)));
    if (err) { errEl.textContent = err; return; }
    if (editingIdx === -1) { list.push(cand); editingIdx = list.length - 1; } else list[editingIdx] = cand;
    await ctrl.saveSnippets(list); errEl.textContent = ''; renderList();
  };
  delBtn.onclick = async () => { if (!ready || editingIdx < 0) return; list.splice(editingIdx, 1); await ctrl.saveSnippets(list); resetForm(); };
  qs(box, '#snip-close').onclick = close;
  renderList();
  void ctrl.ensureSnippetsLoaded().then((res) => {
    if (!box.isConnected) return;
    if (!res.ok) { errEl.textContent = L('片段文件读取失败，已阻止覆盖保存', 'Failed to read snippets file — overwrite blocked'); return; }
    list = res.snippets;
    ready = true;
    setButtonsEnabled(true);
    renderList();
  });
}
