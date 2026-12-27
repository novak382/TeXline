(() => {
  const choices = [...document.querySelectorAll('.atlas-pick button')];
  const captures = [...choices,...document.querySelectorAll('.map-subjects button:not([data-subject="math"])')];
  const frames = [...document.querySelector('#map-stills').content.querySelectorAll('picture')];
  const get = id => document.getElementById(id);
  const zoom = document.querySelector('.zoom');
  const enlarged = zoom.querySelector('img');
  const [prev, next, close] = zoom.querySelectorAll('button');
  const windows = [...document.querySelectorAll('.windows button')];
  const atlas = get('open-still');
  let group, index;
  function display(i) {
    index = (i + group.length) % group.length;
    const map = group === captures;
    const img = (map ? frames[index] : group[index]).querySelector('img');
    get('zoom-title').textContent = group[index].textContent.trim();
    enlarged.alt = map && document.documentElement.lang.startsWith('zh') ? img.dataset.labelZh : img.getAttribute('aria-label') || img.alt;
    // Use the wide, linked source view when enlarged, even on phones.
    const source = map && !frames[index].classList.contains('map-source') &&
      [...frames[index].querySelectorAll('source')].find(item => matchMedia(item.media).matches);
    enlarged.setAttribute('aria-pressed','false');
    enlarged.src = source ? source.srcset : img.getAttribute('src');
    enlarged.parentElement.scrollTo(0,0);
    if (!zoom.open) zoom.showModal();
  }
  atlas.onclick = () => {
    group = captures;
    get('map-stills').content.querySelector('#night-map').media =
      document.documentElement.classList.contains('theme-dark') ? 'all' : 'not all';
    const current = document.querySelector('.map-subjects [aria-pressed=true]');
    display(captures.includes(current) ? captures.indexOf(current)
      : choices.findIndex(button => button.getAttribute('aria-pressed') === 'true'));
  };
  windows.forEach((button,i) => button.onclick = () => { group = windows; display(i); });
  prev.onclick = () => display(index - 1);
  next.onclick = () => display(index + 1);
  close.onclick = () => zoom.close();
  zoom.onclick = event => { if (event.target === zoom) zoom.close(); };
  zoom.onclose = () => { if (!zoom.open) enlarged.removeAttribute('src'); };
  enlarged.onclick = event => {
    const box = enlarged.parentElement;
    const rect = enlarged.getBoundingClientRect();
    const x = event.detail ? (event.clientX - rect.left) / rect.width : .5;
    const y = event.detail ? (event.clientY - rect.top) / rect.height : .5;
    enlarged.setAttribute('aria-pressed', String(enlarged.getAttribute('aria-pressed') !== 'true'));
    box.scrollTo(enlarged.width*x - box.clientWidth/2, enlarged.height*y - box.clientHeight/2);
  };
  enlarged.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      enlarged.click();
    }
  };
  zoom.onkeydown = event => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      display(index + (event.key === 'ArrowRight' ? 1 : -1));
    }
  };
  const menu = document.querySelector('.open-nav');
  const links = get('site-links');
  const fold = () => menu.setAttribute('aria-expanded','false');
  menu.onclick = () => menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('click', event => { if (!menu.contains(event.target)) fold(); });
  document.addEventListener('focusin', event => {
    if (!links.contains(event.target) && event.target !== menu) fold();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      fold();
      menu.focus();
    }
  });
  const { parseTableSource, canEditTable, patchTableSource, tableText } = TeXlineTable;
  const code = get('table-code'), sample = code.textContent, grid = get('table-grid');
  const demo = document.querySelector('.cell-demo'), form = get('table-import');
  const paste = get('table-input'), undo = get('undo-table'), redo = get('redo-table');
  let model, output, revert, copiedTimer;
  const fields = new Map();
  const comparison = get('compare-table');
  comparison.onclick = () => {
    comparison.setAttribute('aria-pressed', String(comparison.getAttribute('aria-pressed') !== 'true'));
    render();
  };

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
    get('paste-warning').hidden = true;
    for (const [field, input] of fields) {
      const changed = input.value !== tableText(model, field);
      input.classList.toggle('modified', changed);
      if (input.title !== input.value) input.title = input.value;
      if (changed) edits.push({from:field.from, to:field.to, insert:input.value});
    }
    const plan = patchTableSource(model, edits);
    output = plan?.latex;
    get('copy-table').disabled = !plan;
    comparison.disabled = !plan?.changes.length;
    get('copy-manual').hidden = true;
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
      if (plan && comparison.getAttribute('aria-pressed') === 'true' && input.classList.contains('modified')) {
        mark.dataset.before = tableText(model,field);
      }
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
    let over = raw.length > 12000;
    get('table-limit').hidden = !over;
    if (over || !raw.trim()) return false;
    const next = parseTableSource(raw);
    over = next.rows.length > 40 || next.aligns.length > 10;
    get('table-limit').hidden = !over;
    if (!canEditTable(next) || over ||
        next.rows.some(row => row.cells.some(c => /[\r\n]/.test(tableText(next,c))))) return false;
    model = next;
    comparison.setAttribute('aria-pressed','true');
    fields.clear();
    revert = null;
    const table = document.createElement('table');
    // Keep a long header or command readable without widening every column.
    const cols = document.createElement('colgroup');
    const widths = model.aligns.map(() => 84);
    for (const row of model.rows) for (const cell of row.cells) {
      const units = [...tableText(model,cell)].reduce((n,c) => n + (c.codePointAt(0) > 255 ? 2 : 1),0);
      const width = Math.min(240, Math.ceil((units * 9 + 20)/cell.colspan));
      for (let k=cell.column;k<cell.column+cell.colspan;k++) widths[k] = Math.max(widths[k], width);
    }
    const total = widths.reduce((a,b) => a+b,0);
    table.style.minWidth = total + 'px';
    for (const width of widths) {
      const col = document.createElement('col');
      col.style.width = (100*width/total)+'%';
      cols.append(col);
    }
    table.append(cols);
    const rowGrid = [];
    model.rows.forEach((row, i) => {
      const rowInputs = [];
      rowGrid.push(rowInputs);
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
        input.title = input.value;
        input.addEventListener('keydown', event => {
          if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
          if (!['Enter','ArrowUp','ArrowDown'].includes(event.key)) return;
          const previous = event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey);
          const adjacent = rowGrid[i + (previous ? -1 : 1)]?.[cell.column];
          if (adjacent) {
            event.preventDefault();
            adjacent.focus({preventScroll:true});
            adjacent.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
          }
        });
        for (let j=0;j<cell.colspan;j++) rowInputs[cell.column+j] = input;
        if (example && i === 3 && cell.column === 2) input.value = '85.7';
        if (example && i === 2 && cell.column === 1) input.value = '82.6';
        input.addEventListener('focus', () => { input.select(); render(cell, true); });
        input.addEventListener('input', () => { revert = null; render(cell); });
        input.addEventListener('paste', event => {
          if (/[\t\r\n]/.test(event.clipboardData?.getData('text/plain') || '')) {
            event.preventDefault();
            get('paste-warning').hidden = false;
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
    get('table-error').hidden = get('table-limit').hidden = true;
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
      get('table-error').hidden = !get('table-limit').hidden;
      get('local-table').hidden = true;
    }
  };
  get('copy-table').onclick = async () => {
    const source = output;
    if (source == null) return;
    try {
      await navigator.clipboard.writeText(source);
      if (output !== source) return;
      get('copy-manual').hidden = true;
      get('table-copied').hidden = false;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { get('table-copied').hidden = true; }, 1800);
    } catch {
      if (output !== source || !form.hidden) return;
      get('copy-manual').hidden = false;
      const selection = window.getSelection();
      selection.selectAllChildren(code);
    }
  };
  open(sample,true);
})();
