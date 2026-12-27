import type { CommandDef } from './commandRegistry';
import type { AppSettings } from './settingsSchema';
import type { MessageKey } from '../ui/locales/zh-CN';

// A saved value is an exception to the built-in layout, never a replacement
// command. New releases can still supply new defaults and keep shortcuts intact.
export type Visibility = AppSettings['menuVisibility'];
export const MENU_LABELS = {
  context: 'menus.context', edit: 'menuEdit', insert: 'menuInsert', slides: 'menus.slides',
} as const satisfies Record<string, MessageKey>;
export type PersonalMenu = keyof typeof MENU_LABELS;
export const MENUS = Object.keys(MENU_LABELS) as PersonalMenu[];

export const SLIDE_LABELS = {
  'slide.new': 'beamer.newSlide',
  'slide.rename': 'beamer.renameSlide',
  'slide.duplicate': 'beamer.duplicateSlide',
  'slide.up': 'beamer.moveSlideUp',
  'slide.down': 'beamer.moveSlideDown',
  overlay: 'menuOverlay',
  'slide.layout': 'beamer.saveAsLayout',
  'slide.delete': 'beamer.deleteSlide',
} as const satisfies Record<string, MessageKey>;
export type SlideAction = keyof typeof SLIDE_LABELS;
export const SLIDE_ACTIONS = Object.keys(SLIDE_LABELS) as SlideAction[];

export const CONTEXT_LABELS = {
  synctex: 'ctxJumpPdf', pin: 'ctxPinThm', tikz: 'ctxEditTikz', table: 'ctxEditTable',
  figure: 'ctxEditFigure', formula: 'ctxEditFormula', togglemath: 'menuToggleMathMode',
  'edit.copy': 'ctxCopy', 'edit.cut': 'ctxCut', 'edit.paste': 'ctxPaste',
  'comment-add': 'app.addComment', agent: 'app.askAi', gotodef: 'menuGotoDef',
  format: 'menuFormatDoc', comment: 'menuToggleComment', 'edit.selectAll': 'menuSelectAll',
  commandPalette: 'menuCommandPalette',
} as const satisfies Record<string, MessageKey>;

export function menuDefault(slot: PersonalMenu, cmd: CommandDef): boolean {
  if (slot === 'slides') return Object.hasOwn(SLIDE_LABELS, cmd.id);
  if (slot === 'context') return Object.hasOwn(CONTEXT_LABELS, cmd.id);
  return slot === cmd.menuSlot;
}

export function menuVisible(prefs: Visibility | undefined, slot: PersonalMenu, cmd: CommandDef): boolean {
  return prefs?.[slot + ':' + cmd.id] ?? menuDefault(slot, cmd);
}

export function setMenuVisible(prefs: Visibility, slot: PersonalMenu, cmd: CommandDef, value: boolean) {
  const next = { ...prefs }, key = slot + ':' + cmd.id;
  if (menuDefault(slot, cmd) === value) delete next[key];
  else next[key] = value;
  return next;
}

export function resetMenu(prefs: Visibility, slot: PersonalMenu) {
  return Object.fromEntries(Object.entries(prefs).filter(([k]) => !k.startsWith(slot + ':')));
}

export function configurable(cmd: CommandDef) {
  return !!cmd.run && (cmd.showInPalette || cmd.menuSlot === 'edit' || cmd.menuSlot === 'insert' ||
    Object.hasOwn(CONTEXT_LABELS, cmd.id));
}
