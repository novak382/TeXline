/**
 * Popover Menu & Context Menu Builder driven by `COMMAND_REGISTRY`.
 * Extracted from `src/main.ts` to keep menu structure, shortcut hints, and actions single-source.
 */
import type { AppSettings, SyncProjectPolicy } from './settingsSchema';
import {
  getCommandShortcut,
  getMenuSlotCommands,
  type CommandAppHost,
  type MainMenuSlot,
} from './commandRegistry';
import { tr, type Lang } from '../ui/i18n';
import type { MessageKey } from '../ui/locales/zh-CN';

export interface MenuUiPrimitives {
  mkMenuBtn: (label: string, shortcut: string, fn: () => void, checked?: boolean) => HTMLButtonElement;
  mkSep: () => HTMLDivElement;
  mkLabel: (text: string) => HTMLDivElement;
  openSubmenuPortal: (trigger: HTMLElement, children: HTMLElement[], alignRight: boolean) => void;
  scheduleCloseSubmenu: () => void;
  placePopover: (pop: HTMLElement, anchor: HTMLElement, alignRight?: boolean) => void;
  closePopovers: (restoreFocus?: boolean) => void;
}

export function renderMainMenuPopover(
  popover: HTMLElement,
  anchor: HTMLElement,
  alignRight: boolean,
  host: CommandAppHost,
  ui: MenuUiPrimitives,
): void {
  const l = host.lang;
  popover.innerHTML = '';

  const buildSlotItems = (slot: MainMenuSlot): HTMLElement[] => {
    const cmds = getMenuSlotCommands(slot, host);
    const out: HTMLElement[] = [];
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i];
      if (cmd.menuSeparatorBefore && out.length > 0) out.push(ui.mkSep());
      const key = cmd.dynamicLabelKey
        ? cmd.dynamicLabelKey(host)
        : (cmd.menuLabelKey || cmd.labelKey);
      const sc = cmd.id === 'ipad-remote'
        ? (host.isMac ? (cmd.macShortcut || '⌘⌥I') : (cmd.defaultShortcut || 'Ctrl+Alt+I'))
        : (cmd.defaultShortcut || '');
      const checked = cmd.checkedWhen ? cmd.checkedWhen(host) : false;
      out.push(ui.mkMenuBtn(tr(l, key), sc, () => cmd.run?.(host), checked));
    }
    return out;
  };

  const mkSub = (labelKey: MessageKey, slot: MainMenuSlot) => {
    const wrap = document.createElement('div');
    wrap.className = 'submenu-wrap';
    const trigger = document.createElement('button');
    trigger.className = 'menu-item';
    trigger.innerHTML = `<span>${tr(l, labelKey)}</span><span class="menu-shortcut">›</span>`;
    const show = () => ui.openSubmenuPortal(trigger, buildSlotItems(slot), alignRight);
    trigger.addEventListener('mouseenter', show);
    trigger.addEventListener('click', (ev) => { ev.stopPropagation(); show(); });
    trigger.addEventListener('mouseleave', () => ui.scheduleCloseSubmenu());
    wrap.appendChild(trigger);
    return wrap;
  };

  const rootItems = getMenuSlotCommands('root', host).map((cmd) => {
    const sc = cmd.defaultShortcut || '';
    const btn = ui.mkMenuBtn(tr(l, cmd.labelKey), sc, () => cmd.run?.(host));
    btn.addEventListener('mouseenter', () => ui.scheduleCloseSubmenu());
    return btn;
  });

  popover.append(
    mkSub('menuFile', 'file'),
    mkSub('menuEdit', 'edit'),
    mkSub('menuInsert', 'insert'),
    mkSub('menuView', 'view'),
    mkSub('menuTypeset', 'typeset'),
    ui.mkSep(),
    ...rootItems,
  );
  ui.placePopover(popover, anchor, alignRight);
}

export interface ContextMenuInput {
  x: number;
  y: number;
  lang: Lang;
  isIpados: boolean;
  hasSelection: boolean;
  hasPdf: boolean;
  hasTheoremAtCursor: boolean;
  visualEnvKind: 'tikz' | 'table' | 'figure' | 'formula' | null;
  hasMathAtCursor: boolean;
  onForwardSync: () => void;
  onPinTheorem: () => void;
  onEditVisualEnv: () => void;
  onToggleMathMode: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onAddComment: () => void;
  onAskAi: () => void;
  onGotoDef: () => void;
  onFormatDoc: () => void;
  onToggleComment: () => void;
  onSelectAll: () => void;
  onCommandPalette: () => void;
}

export function renderContextMenuPopover(
  popover: HTMLElement,
  input: ContextMenuInput,
  ui: Pick<MenuUiPrimitives, 'mkMenuBtn' | 'mkSep' | 'closePopovers'>,
): void {
  const l = input.lang;
  ui.closePopovers();
  popover.innerHTML = '';
  const add = (label: string, sc: string, fn: () => void) => popover.append(ui.mkMenuBtn(label, sc, fn));
  let ctxAdded = false;
  if (input.hasPdf) {
    add(tr(l, 'ctxJumpPdf'), getCommandShortcut('synctex'), input.onForwardSync);
    ctxAdded = true;
  }
  if (input.hasTheoremAtCursor) {
    add(tr(l, 'ctxPinThm'), '', input.onPinTheorem);
    ctxAdded = true;
  }
  if (input.visualEnvKind) {
    const envKeys: Record<'tikz' | 'table' | 'figure' | 'formula', MessageKey> = {
      tikz: 'ctxEditTikz',
      table: 'ctxEditTable',
      figure: 'ctxEditFigure',
      formula: 'ctxEditFormula',
    };
    add(tr(l, envKeys[input.visualEnvKind]), '', input.onEditVisualEnv);
    ctxAdded = true;
  }
  if (input.hasMathAtCursor) {
    add(tr(l, 'menuToggleMathMode'), getCommandShortcut('togglemath'), input.onToggleMathMode);
    ctxAdded = true;
  }
  if (ctxAdded) popover.append(ui.mkSep());
  if (input.hasSelection) {
    add(tr(l, 'ctxCopy'), 'Ctrl+C', input.onCopy);
    add(tr(l, 'ctxCut'), 'Ctrl+X', input.onCut);
  }
  add(tr(l, 'ctxPaste'), 'Ctrl+V', input.onPaste);
  popover.append(ui.mkSep());
  add(tr(l, 'app.addComment'), getCommandShortcut('comment-add'), input.onAddComment);
  if (!input.isIpados) {
    add(tr(l, 'app.askAi'), getCommandShortcut('agent'), input.onAskAi);
  }
  popover.append(ui.mkSep());
  add(tr(l, 'menuGotoDef'), getCommandShortcut('gotodef'), input.onGotoDef);
  add(tr(l, 'menuFormatDoc'), getCommandShortcut('format'), input.onFormatDoc);
  add(tr(l, 'menuToggleComment'), getCommandShortcut('comment'), input.onToggleComment);
  add(tr(l, 'menuSelectAll'), getCommandShortcut('edit.selectAll'), input.onSelectAll);
  add(tr(l, 'menuCommandPalette'), getCommandShortcut('commandPalette'), input.onCommandPalette);
  popover.classList.add('visible');
  popover.style.left = `${Math.min(input.x, window.innerWidth - (popover.offsetWidth || 200) - 8)}px`;
  popover.style.top = `${Math.min(input.y, window.innerHeight - (popover.offsetHeight || 200) - 8)}px`;
}

export interface EnginePopoverInput {
  lang: Lang;
  preferredEngine: AppSettings['preferredEngine'];
  currentFilePath: string;
  docDir: string;
  isDropboxDoc: boolean;
  dropboxWriteBack: boolean;
  syncProvider: string;
  syncIncludeSynctex: boolean;
  syncCustomDirs: readonly string[];
  remoteCompileEnabled: boolean;
  onSelectEngine: (id: AppSettings['preferredEngine']) => void;
  onPublishNow: () => void;
  onSetSyncPolicy: (patch: Partial<SyncProjectPolicy>, toastKey?: MessageKey) => void;
  onToggleIncludeSynctex: () => void;
  onDiffLastPublished: () => void;
  onToggleCustomSyncDir: () => void;
  onRemoteCompile: () => void;
  onCleanRebuild: () => void;
  onShowLog: () => void;
  onEnvDiag: () => void;
}

export function renderEnginePopover(
  popover: HTMLElement,
  anchor: HTMLElement,
  input: EnginePopoverInput,
  ui: Pick<MenuUiPrimitives, 'mkMenuBtn' | 'mkSep' | 'mkLabel' | 'placePopover'>,
): void {
  const l = input.lang;
  popover.innerHTML = '';
  const dirKey = input.docDir.toLowerCase();
  const isCustomMarked = input.syncCustomDirs.some((d) => d.toLowerCase() === dirKey);
  if (input.isDropboxDoc) {
    popover.append(
      ui.mkLabel(tr(l, 'engDropboxTitle')),
      ui.mkMenuBtn(tr(l, 'engDropboxCache'), '', () => input.onSetSyncPolicy({ mode: 'local-only' }), !input.dropboxWriteBack),
      ui.mkMenuBtn(tr(l, 'engDropboxWriteBack'), '', () => input.onSetSyncPolicy({ mode: 'auto-writeback' }), input.dropboxWriteBack),
      ui.mkMenuBtn(tr(l, 'engDropboxPublishNow'), getCommandShortcut('sync-publish'), input.onPublishNow),
      ui.mkMenuBtn(tr(l, 'engDropboxIncludeSync'), '', input.onToggleIncludeSynctex, input.syncIncludeSynctex),
      ui.mkMenuBtn(tr(l, 'engDropboxDiffLast'), '', input.onDiffLastPublished),
      ...(isCustomMarked ? [ui.mkMenuBtn(tr(l, 'engDropboxUnmarkCustom'), '', input.onToggleCustomSyncDir)] : []),
      ui.mkSep(),
    );
  } else if (input.currentFilePath) {
    popover.append(
      ui.mkMenuBtn(tr(l, 'engDropboxMarkCustom'), '', input.onToggleCustomSyncDir),
      ui.mkSep(),
    );
  }
  if (input.remoteCompileEnabled) {
    popover.append(
      ui.mkMenuBtn(tr(l, 'engRemoteCompile'), '', input.onRemoteCompile),
      ui.mkSep(),
    );
  }
  popover.append(
    ui.mkMenuBtn('pdfLaTeX', '', () => input.onSelectEngine('pdflatex'), input.preferredEngine === 'pdflatex'),
    ui.mkMenuBtn('XeLaTeX', '', () => input.onSelectEngine('xelatex'), input.preferredEngine === 'xelatex'),
    ui.mkSep(),
    ui.mkLabel(tr(l, 'engOthers')),
    ui.mkMenuBtn('LuaLaTeX', '', () => input.onSelectEngine('lualatex'), input.preferredEngine === 'lualatex'),
    ui.mkMenuBtn('Latexmk', '', () => input.onSelectEngine('latexmk'), input.preferredEngine === 'latexmk'),
    ui.mkSep(),
    ui.mkMenuBtn(tr(l, 'engResetAuto'), '', () => input.onSelectEngine('auto'), input.preferredEngine === 'auto'),
    ui.mkMenuBtn(tr(l, 'engCleanRebuild'), '', input.onCleanRebuild),
    ui.mkMenuBtn(tr(l, 'engViewLog'), '', input.onShowLog),
    ui.mkMenuBtn(tr(l, 'engCheckEnv'), '', input.onEnvDiag),
  );
  ui.placePopover(popover, anchor, true);
}
