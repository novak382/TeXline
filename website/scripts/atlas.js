(() => {
  const choices = [...document.querySelectorAll('.atlas-pick button')];
  const frames = [...document.querySelectorAll('.atlas-frame picture')];
  let request = 0;
  choices.forEach((button, index) => button.addEventListener('click', async () => {
    const token = ++request;
    const image = frames[index].querySelector('img');
    image.loading = 'eager';
    try { await image.decode(); } catch { if (!image.naturalWidth) return; }
    if (request !== token) return;
    choices.forEach((choice, i) => {
      choice.setAttribute('aria-pressed', String(i === index));
      frames[i].hidden = i !== index;
    });
  }));
  const get = id => document.getElementById(id);
  const { parseTableSource, canEditTable, patchTableSource, tableText } = TeXlineTable;
  const code = get('table-code'), sample = code.textContent, grid = get('table-grid');
  const demo = document.querySelector('.cell-demo'), form = get('table-import');
  const paste = get('table-input'), undo = get('undo-table'), redo = get('redo-table');
  let model, output, revert, copiedTimer;
  const fields = new Map();

  function tokens(fragment, text) {
    let end = 0;
    for (const hit of text.matchAll(/\\(?:begin|end)\{[^{}\n]*\}|\\(?:[a-zA-Z]+|.)|%[^\r\n]*/g)) {
      const span = document.createElement('span');
      span.textContent = hit[0];
      span.className = hit[0][0] === '%' ? 'comment' : hit[0].includes('{') ? 'env' : 'cmd';
      fragment.append(text.slice(end, hit.index), span);
      end = hit.index + hit[0].length;
    }
    fragment.append(text.slice(end));
  }

  // Preview only the returned spans. Clipboard output always comes from the
  // parser, never from the syntax-highlighted DOM.
  function render(active, entering = false) {
    const edits = [];
    for (const [field, input] of fields) {
      const changed = input.value !== tableText(model, field);
      input.classList.toggle('modified', changed);
      if (changed) edits.push({from:field.from, to:field.to, insert:input.value});
    }
    const plan = patchTableSource(model, edits);
    output = plan?.latex;
    get('copy-table').disabled = !plan;
    get('cell-warning').hidden = !!plan;
    get('table-copied').hidden = true;
    undo.hidden = !!revert;
    undo.disabled = !edits.length;
    redo.hidden = !revert;
    const fragment = document.createDocumentFragment();
    let pos = 0, anchor;
    for (const [field, input] of fields) {
      if (field !== active && (!plan || !input.classList.contains('modified'))) continue;
      tokens(fragment, model.raw.slice(pos, field.from));
      const mark = document.createElement('mark');
      mark.textContent = plan ? input.value : tableText(model, field);
      if (field === active) {
        mark.className = entering ? 'current entering' : 'current';
        anchor = mark;
      }
      fragment.append(mark);
      pos = field.to;
    }
    tokens(fragment, model.raw.slice(pos));
    code.replaceChildren(fragment);
    if (anchor) {
      const box = code.parentElement;
      const a = anchor.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (a.bottom > b.bottom || a.top < b.top) box.scrollTop += a.top - b.top - b.height / 2;
      if (a.right > b.right || a.left < b.left) box.scrollLeft += a.left - b.left - b.width / 2;
    }
  }

  function open(raw, example) {
    if (!raw.trim() || raw.length > 12000) return false;
    const next = parseTableSource(raw);
    if (!canEditTable(next) || next.rows.length > 40 || next.aligns.length > 10 ||
        next.rows.some(row => row.cells.some(c => /[\r\n]/.test(tableText(next,c))))) return false;
    model = next;
    fields.clear();
    revert = null;
    const table = document.createElement('table');
    table.style.minWidth = Math.min(840, model.aligns.length * 84) + 'px';
    model.rows.forEach((row, i) => {
      const tr = table.insertRow();
      for (const cell of row.cells) {
        const td = tr.insertCell();
        td.colSpan = cell.colspan;
        const input = document.createElement('input');
        input.type = 'text';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.readOnly = !cell.editable;
        input.setAttribute('aria-label', String.fromCharCode(65 + cell.column) + (i + 1));
        input.value = tableText(model, cell);
        if (example && i === 3 && cell.column === 2) input.value = '85.7';
        if (example && i === 2 && cell.column === 1) input.value = '82.6';
        input.addEventListener('focus', () => { input.select(); render(cell, true); });
        input.addEventListener('input', () => { revert = null; render(cell); });
        input.addEventListener('paste', event => {
          if (/[\t\r\n]/.test(event.clipboardData?.getData('text/plain') || '')) {
            event.preventDefault();
            get('cell-warning').hidden = false;
          }
        });
        input.addEventListener('blur', () => render());
        fields.set(cell, input);
        td.append(input);
      }
    });
    grid.replaceChildren(table);
    get('sample-table').hidden = example;
    render();
    code.parentElement.scrollTop = code.parentElement.scrollLeft = 0;
    return true;
  }
  undo.onclick = () => {
    revert = new Map();
    for (const [field, input] of fields) {
      revert.set(input, input.value);
      input.value = tableText(model,field);
    }
    render();
    redo.focus({preventScroll:true});
  };
  redo.onclick = () => {
    for (const [input,value] of revert) input.value = value;
    revert = null;
    render();
    undo.focus({preventScroll:true});
  };
  function toggleImport(show) {
    demo.classList.toggle('importing', show);
    form.hidden = !show;
    paste.value = '';
    get('table-error').hidden = true;
    get('local-table').hidden = false;
    (show ? paste : get('load-table')).focus({preventScroll:true});
    const top = demo.getBoundingClientRect().top;
    if (top < 60 || top > innerHeight / 2) demo.scrollIntoView({block:'start',behavior:'instant'});
  }
  get('load-table').onclick = () => toggleImport(true);
  get('cancel-table').onclick = () => toggleImport(false);
  get('sample-table').onclick = () => open(sample,true);
  form.onkeydown = event => { if (event.key === 'Escape') toggleImport(false); };
  form.onsubmit = event => {
    event.preventDefault();
    if (open(paste.value,false)) toggleImport(false);
    else {
      get('table-error').hidden = false;
      get('local-table').hidden = true;
    }
  };
  get('copy-table').onclick = async () => {
    const source = output;
    if (source == null) return;
    try {
      await navigator.clipboard.writeText(source);
      if (output !== source) return;
      get('table-copied').hidden = false;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { get('table-copied').hidden = true; }, 1800);
    } catch {
      const selection = window.getSelection();
      selection.selectAllChildren(code);
    }
  };
  open(sample,true);
})();
