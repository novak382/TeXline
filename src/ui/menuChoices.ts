import { COMMAND_REGISTRY, type CommandDef } from '../core/commandRegistry';
import {
  configurable, menuDefault, menuVisible, resetMenu, setMenuVisible, CONTEXT_LABELS, MENU_LABELS,
  MENUS, SLIDE_LABELS, type PersonalMenu, type Visibility,
} from '../core/menuPreferences';
import { tr, type Lang } from './i18n';
import './menuChoices.css';

type Change = (next: Visibility) => void;

function button(label: string, cls: string) {
  const btn = document.createElement('button');
  btn.className = cls;
  btn.type = 'button';
  const text = document.createElement('span');
  text.textContent = label;
  btn.append(text);
  return btn;
}

function toggle(label: string, slot: PersonalMenu, cmd: CommandDef, prefs: Visibility,
  onToggle: (checked: boolean) => void) {
  const btn = button(label, 'menu-item');
  btn.dataset.menu = slot;
  btn.dataset.id = cmd.id;
  const check = (flag: boolean) => {
    btn.setAttribute('aria-pressed', String(flag));
    btn.classList.toggle('active-check', flag);
  };
  check(menuVisible(prefs, slot, cmd));
  btn.onclick = () => {
    const next = !btn.classList.contains('active-check');
    check(next);
    onToggle(next);
  };
  return btn;
}

export function openMenuChoices(controller: AbortController, row: HTMLElement, x: number | undefined,
  y: number | undefined, cmd: CommandDef, lang: Lang, prefs: Visibility = {}, onChange: Change, input: HTMLElement) {
  if (!configurable(cmd) || controller.signal.aborted) return controller.abort();
  const pop = document.createElement('div');
  pop.className = 'popover visible menu-choices';
  pop.setAttribute('role', 'group');
  pop.setAttribute('aria-label', tr(lang, cmd.labelKey));
  const label = document.createElement('div');
  label.className = 'popover-section-label';
  label.textContent = tr(lang, 'menus.show');
  pop.append(label);
  const items = MENUS.map(slot => toggle(tr(lang, MENU_LABELS[slot]), slot, cmd, prefs, checked => {
    prefs = setMenuVisible(prefs, slot, cmd, checked);
    onChange(prefs);
  }));
  pop.append(...items);
  document.body.append(pop);
  const rect = row.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(x ?? rect.right - 12, innerWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top = Math.max(8, Math.min(y ?? rect.top, innerHeight - pop.offsetHeight - 8)) + 'px';
  const { signal } = controller;
  signal.addEventListener('abort', () => pop.remove(), { once: true });
  const dismiss = () => {
    controller.abort();
    if (input.isConnected) input.focus({ preventScroll: true });
  };
  document.addEventListener('pointerdown', e => {
    if (!pop.contains(e.target as Node)) controller.abort();
  }, { signal, capture: true });
  window.addEventListener('resize', dismiss, { signal, once: true });
  row.parentElement?.addEventListener('scroll', dismiss, { signal, once: true });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      dismiss();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length].focus();
    }
  }, { signal, capture: true });
  items[0].focus({ preventScroll: true });
}

export function mountMenuPreferences(host: HTMLElement, lang: Lang, prefs: Visibility = {}, onChange: Change, ipad: boolean) {
  const commands = COMMAND_REGISTRY.filter(c => configurable(c) && (!ipad || c.id !== 'agent'));
  const bar = document.createElement('div'), body = document.createElement('div');
  bar.className = 'menu-tabs';
  body.className = 'menu-entries';
  const restore = button(tr(lang, 'menus.reset'), 'menu-restore');
  let slot: PersonalMenu = 'context';
  const tabs = MENUS.map(key => {
    const tab = button(tr(lang, MENU_LABELS[key]), 'menu-tab');
    tab.dataset.slot = key;
    tab.onclick = () => render(key);
    return tab;
  });
  const add = document.createElement('select');
  add.className = 'settings-select menu-add';
  add.setAttribute('aria-label', tr(lang, 'menus.add'));
  function commit(next: Visibility) {
    prefs = next;
    restore.disabled = !Object.keys(prefs).some(key => key.startsWith(slot + ':'));
    onChange(next);
  }
  function render(next: PersonalMenu) {
    slot = next;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.slot === slot));
    restore.disabled = !Object.keys(prefs).some(key => key.startsWith(slot + ':'));
    body.replaceChildren();
    body.scrollTop = 0;
    const special: Record<string, Parameters<typeof tr>[1]> = slot === 'context' ? CONTEXT_LABELS :
      slot === 'slides' ? SLIDE_LABELS : {};
    const ids = Object.keys(special);
    const order = (c: CommandDef) => ids.length ? ids.indexOf(c.id) : c.menuOrder ?? 999;
    const defaults = commands.filter(c => menuDefault(slot, c)).sort((a, b) => order(a) - order(b));
    const others = commands.filter(c => !menuDefault(slot, c));
    const extras = others.filter(c => (slot + ':' + c.id) in prefs);
    for (const cmd of [...defaults, ...extras]) {
      const label = tr(lang, special[cmd.id] || cmd.menuLabelKey || cmd.labelKey);
      body.append(toggle(label, slot, cmd, prefs, value => commit(setMenuVisible(prefs, slot, cmd, value))));
    }
    const first = new Option(tr(lang, 'menus.add'), '');
    first.disabled = true;
    add.replaceChildren(first);
    const candidates = others.filter(c => !extras.includes(c))
      .map(c => new Option(tr(lang, c.labelKey), c.id)).sort((a,b) => a.text.localeCompare(b.text, lang));
    add.append(...candidates);
    add.value = '';
    add.disabled = !candidates.length;
  }
  add.onchange = () => {
    const cmd = commands.find(c => c.id === add.value);
    if (!cmd) return;
    commit(setMenuVisible(prefs, slot, cmd, true));
    render(slot);
    const entry = body.querySelector<HTMLButtonElement>('[data-id="' + cmd.id + '"]');
    if (entry) {
      body.scrollTop = entry.offsetTop - body.clientHeight / 2;
      entry.focus({ preventScroll: true });
    }
  };
  restore.onclick = () => { commit(resetMenu(prefs, slot)); render(slot); };
  bar.append(...tabs);
  const footer = document.createElement('div');
  footer.className = 'menu-tail';
  footer.append(add, restore);
  host.className = 'menu-preferences';
  host.append(bar, body, footer);
  render(slot);
}
