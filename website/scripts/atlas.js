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
  const cell = document.getElementById('edit-cell');
  cell.addEventListener('click', () => {
    const changed = cell.textContent === '12';
    cell.setAttribute('aria-pressed', String(changed));
    document.getElementById('cell-value').textContent = cell.textContent = changed ? '14' : '12';
  });
})();
