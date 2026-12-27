export interface ResumeAction {
  id: 'edit' | 'changes' | 'review' | 'error';
  text: string;
  run: () => void;
}

export function showResume(parent: HTMLElement, line: number, actions: ResumeAction[], closeLabel: string, dismiss: () => void): () => void {
  const chip = document.createElement('div');
  chip.className = 'research-resume';
  chip.setAttribute('role', 'group');
  const abort = new AbortController();
  const button = (id: string, text: string, run: () => void) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.resume = id;
    btn.textContent = text;
    btn.onclick = () => { dismiss(); run(); };
    chip.append(btn);
    return btn;
  };
  for (const action of actions) {
    const btn = button(action.id, action.text, action.run);
    if (action.id === 'edit') {
      const n = document.createElement('span');
      n.textContent = String(line);
      btn.prepend(n);
    }
  }
  const close = button('close', '', () => {});
  close.setAttribute('aria-label', closeLabel);
  parent.append(chip);
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' || (!chip.contains(ev.target as Node) && !ev.ctrlKey && !ev.metaKey &&
        (ev.key.length === 1 || ev.key === 'Enter' || ev.key === 'Backspace'))) dismiss();
  }, { capture: true, signal: abort.signal });
  document.addEventListener('pointerdown', ev => {
    if (!chip.contains(ev.target as Node)) dismiss();
  }, { capture: true, signal: abort.signal });
  return () => { abort.abort(); chip.remove(); };
}
