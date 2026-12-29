/** Shortest unambiguous parent suffix for each duplicated basename.
 * Paths remain unchanged for IO, the tooltip and the search index.
 */
export function bufferDirectories(buffers: readonly {filePath: string}[]): Map<string,string> {
  const byName = new Map<string,string[]>(), result = new Map<string,string>();
  for (const {filePath} of buffers) {
    if (!filePath) continue;
    const name = filePath.slice(Math.max(filePath.lastIndexOf('/'),filePath.lastIndexOf('\\'))+1).toLowerCase();
    const group = byName.get(name);
    if (group) group.push(filePath);
    else byName.set(name,[filePath]);
  }
  for (const paths of byName.values()) {
    if (paths.length < 2) continue;
    const parents = paths.map(path => path.split(/[\\/]/).filter(Boolean).slice(0,-1));
    for (let i=0;i<paths.length;i++) {
      const p = parents[i];
      let needed = 1;
      for (const other of parents) {
        if (p === other) continue;
        let depth = 0;
        while (depth < p.length && depth < other.length &&
          p[p.length-1-depth].toLowerCase() === other[other.length-1-depth].toLowerCase()) depth++;
        needed = Math.max(needed,depth+1);
      }
      if (p.length) result.set(paths[i],p.slice(-needed).join('/')+'/');
    }
  }
  return result;
}

/** Arrow keys explore tabs. Only explicit activation loads a different document. */
export function handleBufferKey(ev: KeyboardEvent, bar: HTMLElement): void {
  if (ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
  const tab = ev.target;
  if (!(tab instanceof HTMLElement) || !tab.classList.contains('buffer-tab')) return;
  let next: Element | null;
  switch (ev.key) {
    case 'ArrowLeft': next = tab.previousElementSibling ?? bar.lastElementChild; break;
    case 'ArrowRight': next = tab.nextElementSibling ?? bar.firstElementChild; break;
    case 'Home': next = bar.firstElementChild; break;
    case 'End': next = bar.lastElementChild; break;
    case 'Enter': case ' ': next = tab; break;
    default: return;
  }
  ev.preventDefault();
  ev.stopPropagation();
  if (!(next instanceof HTMLElement)) return;
  if (ev.key === 'Enter' || ev.key === ' ') {
    if (!ev.repeat) next.click();
    return;
  }
  next.focus({preventScroll:true});
  next.scrollIntoView({block:'nearest',inline:'nearest'});
}
