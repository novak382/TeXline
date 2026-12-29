import type { CommandItem } from '../core/commandRegistry';
import { renderShortcutKeycaps } from './icons';

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\\/g, '/');
const STEP = 34, BUFFER = 8, VISIBLE = 12; // 368px viewport + one partial row
const idFor = (index: number) => `palette-option-${index}`;

/** Keep project order and command priority stable within each match class. */
export function matchCommands(items: CommandItem[], query: string): CommandItem[] {
  const q = fold(query).trim();
  if (!q) return items;
  const words = [...new Set(q.split(/\s+/))];
  const groups: CommandItem[][] = [[], [], [], []];
  for (const item of items) {
    const label = fold(item.label);
    if (label === q) groups[0].push(item);
    else if (label.startsWith(q)) groups[1].push(item);
    else if (words.every(word => label.includes(word))) groups[2].push(item);
    else {
      const text = label + ' ' + fold(item.keywords + ' ' + (item.shortcut || ''));
      if (words.every(word => text.includes(word))) groups[3].push(item);
    }
  }
  return groups.flat();
}

export class PaletteResults {
  private source: CommandItem[] = [];
  private matches: CommandItem[] = [];
  private index = 0;
  private start = -1;
  private readonly rows = document.createElement('div');
  private frame = 0;
  private releaseTimer = 0;
  private empty = '';

  constructor(private readonly list: HTMLElement, private readonly input: HTMLInputElement,
    private readonly isCommand: (id: string) => boolean,
    private readonly execute: (item: CommandItem) => void) {
    list.style.setProperty('--palette-row-size', STEP + 'px');
    list.addEventListener('scroll', () => {
      if (!this.matches.length) return;
      this.paint();
      this.fade();
    });
    list.addEventListener('mousedown', ev => {
      if (ev.button === 0 && (ev.target as Element).closest('.palette-row')) ev.preventDefault();
    });
    list.addEventListener('click', ev => {
      const row = (ev.target as Element).closest<HTMLElement>('.palette-row');
      const cmd = row && this.matches[Number(row.dataset.index)];
      if (cmd && this.rows.contains(row)) this.execute(cmd);
    });
  }

  open(source: CommandItem[], empty: string): void {
    clearTimeout(this.releaseTimer);
    this.source = source;
    this.empty = empty;
    this.input.setAttribute('aria-expanded', 'true');
    this.input.value = '';
    this.filter();
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.input.removeAttribute('aria-activedescendant');
    this.input.setAttribute('aria-expanded', 'false');
    this.source = this.matches = [];
    clearTimeout(this.releaseTimer);
    // Preserve the last painted rows for the short glass exit transition.
    this.releaseTimer = window.setTimeout(() => {
      this.rows.replaceChildren();
      this.list.replaceChildren();
      this.input.value = '';
    }, 170);
  }

  filter(): void {
    this.matches = matchCommands(this.source, this.input.value);
    this.start = -1;
    this.index = 0;
    this.list.scrollTop = 0;
    if (this.matches.length) {
      this.rows.style.height = this.matches.length * STEP + 'px';
      if (!this.rows.isConnected) this.list.replaceChildren(this.rows);
      this.paint();
    } else {
      const message = document.createElement('div');
      message.className = 'palette-empty';
      message.setAttribute('role','status');
      message.textContent = this.empty;
      this.rows.replaceChildren();
      this.input.removeAttribute('aria-activedescendant');
      this.list.replaceChildren(message);
    }
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.fade());
  }

  keydown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const item = this.matches[this.index];
      if (item) this.execute(item);
      return;
    }
    let target = this.index;
    switch (ev.key) {
      case 'ArrowUp': target--; break;
      case 'ArrowDown': target++; break;
      case 'PageUp': case 'PageDown':
        target += (ev.key === 'PageUp' ? -1 : 1) * Math.max(1, Math.floor((this.list.clientHeight - 10) / STEP) - 1);
        break;
      case 'Home': case 'End':
        if (this.input.value && !(ev.ctrlKey || ev.metaKey)) return;
        target = ev.key === 'Home' ? 0 : this.matches.length - 1;
        break;
      default: return;
    }
    ev.preventDefault();
    if (!this.matches.length) return;
    this.index = Math.max(0, Math.min(this.matches.length - 1, target));
    const y = this.index * STEP;
    const viewport = this.list.clientHeight - 10;
    if (y < this.list.scrollTop) this.list.scrollTop = y;
    else if (y + STEP + 15 > this.list.scrollTop + viewport)
      this.list.scrollTop = y + STEP + 15 - viewport;
    this.paint(true);
  }

  private fade(): void {
    const el = this.list;
    el.parentElement?.classList.toggle('has-more', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }

  private paint(selectionChanged = false): void {
    const top = Math.floor(this.list.scrollTop / STEP);
    const length = this.matches.length;
    const count = VISIBLE + BUFFER * 2;
    const start = Math.max(0, Math.min(length - count, top - BUFFER));
    // A margin on both sides keeps a small scroll from replacing a pressed row.
    if (this.start < 0 || Math.abs(this.start - start) >= BUFFER / 2) {
      this.start = start;
      this.rows.style.paddingTop = start * STEP + 'px';
      const batch = document.createDocumentFragment();
      for (let i = start; i < Math.min(start + count, length); i++) {
        const cmd = this.matches[i];
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'palette-row';
        row.id = idFor(i);
        row.tabIndex = -1;
        row.dataset.index = String(i);
        row.setAttribute('role','option');
        row.setAttribute('aria-posinset', String(i + 1));
        row.setAttribute('aria-setsize', String(length));
        if (this.isCommand(cmd.id)) row.dataset.command = cmd.id;
        const label = document.createElement('span');
        label.className = 'palette-label';
        label.textContent = cmd.label;
        row.appendChild(label);
        if (cmd.shortcut) row.insertAdjacentHTML('beforeend', renderShortcutKeycaps(cmd.shortcut));
        else if (cmd.detail) {
          const detail = document.createElement('span');
          detail.className = 'palette-detail';
          detail.textContent = cmd.detail;
          row.appendChild(detail);
        }
        batch.appendChild(row);
      }
      this.rows.replaceChildren(batch);
    } else if (!selectionChanged) return;
    const previous = this.rows.querySelector('.selected');
    previous?.classList.remove('selected');
    previous?.removeAttribute('aria-selected');
    const current = this.rows.children[this.index - this.start];
    if (current) {
      current.classList.add('selected');
      current.setAttribute('aria-selected','true');
      this.input.setAttribute('aria-activedescendant',current.id);
    } else this.input.removeAttribute('aria-activedescendant');
  }
}
