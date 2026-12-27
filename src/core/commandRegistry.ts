/**
 * Unified Command, Shortcut & Menu Registry (Single Source of Truth).
 *
 * Drives:
 *  1. Global keyboard shortcut dispatch (Windows/Linux Ctrl + macOS Cmd/Opt + capture-phase review keys)
 *  2. Command Palette (`Ctrl+K` / `Cmd+K`)
 *  3. Main overflow menu (`File / Edit / Insert / View / Typeset / Root`) & Context menu shortcuts
 *  4. Settings → Shortcuts sheet (zero hardcoded shortcut tables in settingsModal.ts)
 *  5. 1:1 macOS native menu parity check against `apple/macOS/TeXlineMacApp.swift` & `apple/Shared/AppleInteractions.swift`
 */
import type { AppSettings, CustomCommandSpec } from './settingsSchema';
export { CONTEXT_LABELS } from './menuPreferences';
import {
  configurable, menuDefault, menuVisible, SLIDE_ACTIONS, SLIDE_LABELS, type PersonalMenu, type SlideAction,
} from './menuPreferences';
import { tr, type Lang } from '../ui/i18n';
import type { MessageKey } from '../ui/locales/zh-CN';

export type CommandCategory =
  | 'file'
  | 'edit'
  | 'insert'
  | 'view'
  | 'typeset'
  | 'pdf'
  | 'ai'
  | 'review'
  | 'sync'
  | 'tools';

export type CommandPlatform = 'win32' | 'macos' | 'ipados';
export type MainMenuSlot = 'file' | 'edit' | 'insert' | 'view' | 'typeset' | 'root';

export interface CommandItem {
  id: string;
  label: string;
  shortcut?: string;
  detail?: string;
  keywords: string;
  run: () => void;
}

export interface CommandAppHost {
  readonly settings: AppSettings;
  readonly lang: Lang;
  readonly isMac: boolean;
  readonly isIpados: boolean;
  readonly supportsIpadSharing: boolean;
  readonly focusMode: boolean;
  readonly isBeamerActive: boolean;
  readonly isSidebarVisible: boolean;
  readonly isDropboxDoc: boolean;
  readonly hasLastExternalSync: boolean;
  readonly hasPendingReviewHunks: () => boolean;
  readonly isExtEnabled: (id: string) => boolean;
  readonly isModalVisible: () => boolean;
  readonly isPaletteVisible: () => boolean;
  readonly isEditorComposing: () => boolean;
  readonly dismissPreviewIfActive: () => void;
  readonly handleEscape: () => void;
  readonly toggleFocusBarVisible: () => void;

  // Actions
  newDocument: () => void;
  openTemplates: () => void;
  openFileDialog: () => void;
  openCommandPalette: (mode: 'commands' | 'files') => void;
  runSlideAction: (action: SlideAction) => void;
  runClipboardAction: (action: 'copy' | 'cut' | 'paste') => void;
  saveCurrentFile: () => void;
  saveFileAs: () => void;
  closeBuffer: () => void;
  cycleBuffer: (delta: 1 | -1) => void;
  openProjectFiles: () => void;
  openPaperTimeline: () => void;
  openCollabDrawer: (tab?: 'comments' | 'changes', focusComment?: boolean) => void;
  toggleCollabDrawer: () => void;
  openAgentDrawer: (view?: 'assist' | 'accounts') => void;
  toggleAgentDrawer: () => void;
  createProjectAgentsMd: () => void;
  openGitModal: () => void;
  openLatexDiff: (preset?: 'published') => void;
  openLastExternalSyncReview: () => void;

  // Edit actions
  undo: () => void;
  redo: () => void;
  openFindOrPdfFind: (replace: boolean) => void;
  toggleComment: () => void;
  moveLineUp: () => void;
  moveLineDown: () => void;
  duplicateDown: () => void;
  deleteLine: () => void;
  formatCurrentDocument: () => void;
  gotoDefinitionAtCursor: () => void;
  readingTravel: (delta: -1 | 1) => boolean;
  toggleMathMode: (toastOnMiss: boolean) => void;
  cycleDelimiterSize: (delta: 1 | -1) => void;
  togglePreambleFold: () => void;
  editObjectAtCursor: () => void;
  openBeamerOverlayWorkbench: () => void;
  openSnippetManager: () => void;
  selectAll: () => void;

  // Insert actions
  openBibliography: () => void;
  insertResearchObject: (kind: 'footnote' | 'quote') => void;
  openTableEditor: () => void;
  openFormulaEditor: () => void;
  openFigureEditor: () => void;
  openTikzEditor: () => void;

  // View / Layout / Focus actions
  setWindowLayoutMode: (mode: 'dual' | 'single') => void;
  toggleWindowLayoutMode: () => void;
  tileSideBySide: () => void;
  openIpadRemote: (quick?: boolean) => void;
  toggleFocusMode: () => void;
  toggleBeamerMode: () => void;
  toggleSidebar: () => void;
  togglePaperMap: () => void;
  readonly paperMapOpen: boolean;
  pinAtCursor: () => void;
  toggleBooleanEditorSetting: (
    key: 'mathPreviewEnabled' | 'showLineNumbers' | 'wordWrap' | 'spotlightEnabled' | 'typewriterMode',
  ) => void;

  // Typeset / Sync / Review / Extensions / Settings
  compileCurrentFile: () => void;
  publishCurrentPdf: () => void;
  toggleSyncFolderMode: () => void;
  toggleCustomSyncDir: () => void;
  checkConflictCopies: () => void;
  compileViaRemoteSsh: () => void;
  openRemoteCompileConfig: () => void;
  cleanCacheAndRebuild: () => void;
  triggerForwardSync: () => void;
  togglePointToCite: () => void;
  openPreflightCheck: () => void;
  showDiagnosticsLog: () => void;
  openEnvDiagnostics: () => void;
  handlePdfButtonClick: () => void;
  navigateReviewHunk: (delta: 1 | -1) => void;
  resolveActiveReviewHunk: (action: 'accept' | 'reject') => void;
  openOnboardingGuide: () => void;
  openSettings: (tab?: 'general' | 'extensions' | 'aiLink' | 'shortcuts') => void;
  openAppearanceThemes: () => void;
  openSnippetPacks: () => void;
  openWordCountModal: () => void;
  openPatchImport: () => void;
  openLabelRefactor: () => void;
  openProjectProfiles: () => void;
  openSubmissionBundle: () => void;
  openCustomCommands: () => void;
  runCustomCommand: (cmd: CustomCommandSpec) => void;
}

export interface CommandDef {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly dynamicLabelKey?: (ctx: CommandAppHost) => MessageKey;
  readonly menuLabelKey?: MessageKey;
  readonly keywords?: string;
  readonly defaultShortcut?: string;
  readonly altShortcuts?: readonly string[];
  readonly macShortcut?: string;
  readonly category: CommandCategory;
  readonly platforms?: readonly CommandPlatform[];
  readonly menuSlot?: MainMenuSlot;
  readonly menuOrder?: number;
  readonly menuSeparatorBefore?: boolean;
  readonly showInPalette?: boolean;
  readonly paletteOrder?: number;
  readonly showInShortcutsSheet?: boolean;
  readonly shortcutsOrder?: number;
  /** Exact command name registered in `apple/macOS/TeXlineMacApp.swift` (`addCommand`) & `AppleInteractions.swift`. */
  readonly macMenuAction?: string;
  /** Modifier chord for Ctrl/Cmd keydown dispatch (`t`, `shift+p`, `alt+j`, `,`, `'`, etc.). */
  readonly modKeySig?: string;
  readonly altModKeySigs?: readonly string[];
  readonly checkedWhen?: (ctx: CommandAppHost) => boolean;
  readonly enabledWhen?: (ctx: CommandAppHost) => boolean;
  readonly run?: (ctx: CommandAppHost) => void;
}

export const COMMAND_REGISTRY: readonly CommandDef[] = [
  // ---- File & Tabs ----
  {
    id: 'file.new',
    labelKey: 'menuNewBlank',
    keywords: 'new blank file 新建 文件',
    defaultShortcut: 'Ctrl+N',
    macShortcut: '⌘N',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 10,
    showInPalette: false,
    macMenuAction: 'n',
    modKeySig: 'n',
    run: (ctx) => ctx.newDocument(),
  },
  {
    id: 'tpl',
    labelKey: 'menuFromTemplate',
    keywords: 'template 模板',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 20,
    showInPalette: true,
    paletteOrder: 330,
    run: (ctx) => ctx.openTemplates(),
  },
  {
    id: 'file.open',
    labelKey: 'menuOpenFile',
    keywords: 'open file 打开 文件',
    defaultShortcut: 'Ctrl+O',
    macShortcut: '⌘O',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 30,
    showInPalette: false,
    macMenuAction: 'o',
    modKeySig: 'o',
    run: (ctx) => ctx.openFileDialog(),
  },
  {
    id: 'quickfile',
    labelKey: 'menuQuickSwitch',
    keywords: 'file open switch 文件 切换',
    defaultShortcut: 'Ctrl+P',
    macShortcut: '⌘P',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 40,
    showInPalette: true,
    paletteOrder: 20,
    showInShortcutsSheet: true,
    shortcutsOrder: 40,
    macMenuAction: 'p',
    modKeySig: 'p',
    run: (ctx) => ctx.openCommandPalette('files'),
  },
  {
    id: 'file.save',
    labelKey: 'menuSave',
    keywords: 'save file 保存',
    defaultShortcut: 'Ctrl+S',
    macShortcut: '⌘S',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 50,
    showInPalette: false,
    macMenuAction: 's',
    modKeySig: 's',
    run: (ctx) => ctx.saveCurrentFile(),
  },
  {
    id: 'file.saveAs',
    labelKey: 'menuSaveAs',
    keywords: 'save as 另存为',
    defaultShortcut: 'Ctrl+Shift+S',
    macShortcut: '⇧⌘S',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 60,
    showInPalette: false,
    macMenuAction: 'saveAs',
    modKeySig: 'shift+s',
    run: (ctx) => ctx.saveFileAs(),
  },
  {
    id: 'closetab',
    labelKey: 'menuCloseTab',
    keywords: 'close tab buffer 关闭 标签',
    defaultShortcut: 'Ctrl+W',
    macShortcut: '⌘W',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 70,
    showInPalette: true,
    paletteOrder: 40,
    showInShortcutsSheet: true,
    shortcutsOrder: 60,
    macMenuAction: 'close',
    modKeySig: 'w',
    run: (ctx) => ctx.closeBuffer(),
  },
  {
    id: 'nexttab',
    labelKey: 'menuNextTab',
    keywords: 'tab buffer next switch 标签 缓冲',
    defaultShortcut: 'Ctrl+Tab',
    macShortcut: '⇧⌘]',
    category: 'file',
    showInPalette: true,
    paletteOrder: 30,
    showInShortcutsSheet: true,
    shortcutsOrder: 50,
    macMenuAction: 'nextTab',
    run: (ctx) => ctx.cycleBuffer(1),
  },
  {
    id: 'prevtab',
    labelKey: 'menuNextTab',
    keywords: 'tab buffer previous switch 上一个 标签',
    defaultShortcut: 'Ctrl+Shift+Tab',
    macShortcut: '⇧⌘[',
    category: 'file',
    showInPalette: false,
    macMenuAction: 'prevTab',
    run: (ctx) => ctx.cycleBuffer(-1),
  },
  {
    id: 'proj',
    labelKey: 'menuProjectFiles',
    keywords: 'project rename search 项目',
    category: 'file',
    menuSlot: 'file',
    menuOrder: 80,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 320,
    run: (ctx) => ctx.openProjectFiles(),
  },
  {
    id: 'file.projectMenu',
    labelKey: 'fileTreeTitle',
    keywords: 'project menu directory files 当前目录',
    macShortcut: '⌥⌘P',
    category: 'file',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'projectMenu',
  },
  {
    id: 'version-timeline',
    labelKey: 'timeline.open',
    keywords: 'local history restore versions 本地 历史 恢复 版本 时间轴',
    category: 'review',
    menuSlot: 'file',
    menuOrder: 91,
    showInPalette: true,
    paletteOrder: 341,
    enabledWhen: (ctx) => !ctx.isIpados,
    run: (ctx) => ctx.openPaperTimeline(),
  },
  {
    id: 'collab',
    labelKey: 'app.reviewCollaboration2',
    menuLabelKey: 'app.reviewCollaboration',
    keywords: 'review comment track changes 协作 审阅',
    defaultShortcut: 'Ctrl+Shift+R',
    macShortcut: '⇧⌘R',
    category: 'review',
    menuSlot: 'file',
    menuOrder: 90,
    showInPalette: true,
    paletteOrder: 340,
    modKeySig: 'shift+r',
    run: (ctx) => ctx.openCollabDrawer('comments'),
  },
  {
    id: 'agent',
    labelKey: 'agent.aiAssistant',
    menuLabelKey: 'app.aiAssistant',
    keywords: 'ai agent codex claude gemini openai 助手',
    defaultShortcut: 'Ctrl+Shift+A',
    macShortcut: '⇧⌘A',
    category: 'ai',
    platforms: ['win32', 'macos'],
    menuSlot: 'file',
    menuOrder: 100,
    showInPalette: true,
    paletteOrder: 380,
    modKeySig: 'shift+a',
    enabledWhen: (ctx) => !ctx.isIpados,
    run: (ctx) => ctx.openAgentDrawer('assist'),
  },
  {
    id: 'git',
    labelKey: 'menuGit',
    keywords: 'git commit branch merge 版本',
    category: 'file',
    platforms: ['win32', 'macos'],
    menuSlot: 'file',
    menuOrder: 110,
    showInPalette: true,
    paletteOrder: 410,
    enabledWhen: (ctx) => !ctx.isIpados,
    run: (ctx) => ctx.openGitModal(),
  },
  {
    id: 'latexdiff',
    labelKey: 'menuLatexDiff',
    keywords: 'latexdiff diff revision 修订 对比',
    category: 'typeset',
    menuSlot: 'file',
    menuOrder: 120,
    showInPalette: true,
    paletteOrder: 130,
    run: (ctx) => ctx.openLatexDiff(),
  },
  {
    id: 'extdiff',
    labelKey: 'menuReviewLastSync',
    keywords: 'external sync diff 外部 更新',
    category: 'sync',
    menuSlot: 'file',
    menuOrder: 130,
    showInPalette: true,
    paletteOrder: 240,
    enabledWhen: (ctx) => ctx.hasLastExternalSync,
    run: (ctx) => ctx.openLastExternalSyncReview(),
  },

  // ---- Edit ----
  ...(['copy', 'cut', 'paste'] as const).map((action): CommandDef => ({
    id: 'edit.' + action,
    labelKey: ({ copy: 'ctxCopy', cut: 'ctxCut', paste: 'ctxPaste' } as const)[action],
    defaultShortcut: 'Ctrl+' + ({ copy: 'C', cut: 'X', paste: 'V' })[action],
    keywords: action,
    category: 'edit',
    showInPalette: true,
    run: ctx => ctx.runClipboardAction(action),
  })),
  ...SLIDE_ACTIONS.filter(id => id !== 'overlay').map((id): CommandDef => ({
    id,
    labelKey: SLIDE_LABELS[id],
    category: 'edit',
    keywords: 'beamer slide 幻灯片 ' + id,
    showInPalette: true,
    enabledWhen: ctx => ctx.isBeamerActive,
    run: ctx => ctx.runSlideAction(id),
  })),
  {
    id: 'edit.undo',
    labelKey: 'menuUndo',
    defaultShortcut: 'Ctrl+Z',
    macShortcut: '⌘Z',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 10,
    showInPalette: false,
    run: (ctx) => ctx.undo(),
  },
  {
    id: 'edit.redo',
    labelKey: 'menuRedo',
    defaultShortcut: 'Ctrl+Y',
    macShortcut: '⇧⌘Z',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 20,
    showInPalette: false,
    run: (ctx) => ctx.redo(),
  },
  {
    id: 'find',
    labelKey: 'menuFindReplace',
    keywords: 'find replace 查找 替换',
    defaultShortcut: 'Ctrl+F',
    macShortcut: '⌘F',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 30,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 520,
    showInShortcutsSheet: true,
    shortcutsOrder: 130,
    macMenuAction: 'f',
    modKeySig: 'f',
    run: (ctx) => ctx.openFindOrPdfFind(false),
  },
  {
    id: 'edit.replace',
    labelKey: 'menuFindReplace',
    defaultShortcut: 'Ctrl+H',
    macShortcut: '⌥⌘F',
    category: 'edit',
    showInPalette: false,
    modKeySig: 'h',
    run: (ctx) => ctx.openFindOrPdfFind(true),
  },
  {
    id: 'comment',
    labelKey: 'menuToggleComment',
    keywords: 'comment 注释',
    defaultShortcut: 'Ctrl+/',
    macShortcut: '⌘/',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 40,
    showInPalette: true,
    paletteOrder: 530,
    showInShortcutsSheet: true,
    shortcutsOrder: 180,
    run: (ctx) => ctx.toggleComment(),
  },
  {
    id: 'edit.moveUp',
    labelKey: 'menuMoveUp',
    defaultShortcut: 'Alt+↑',
    macShortcut: '⌥↑',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 50,
    showInPalette: false,
    showInShortcutsSheet: true,
    shortcutsOrder: 190,
    run: (ctx) => ctx.moveLineUp(),
  },
  {
    id: 'edit.moveDown',
    labelKey: 'menuMoveDown',
    defaultShortcut: 'Alt+↓',
    macShortcut: '⌥↓',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 60,
    showInPalette: false,
    showInShortcutsSheet: true,
    shortcutsOrder: 200,
    run: (ctx) => ctx.moveLineDown(),
  },
  {
    id: 'edit.dupDown',
    labelKey: 'menuDupDown',
    defaultShortcut: 'Shift+Alt+↓',
    macShortcut: '⇧⌥↓',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 70,
    showInPalette: false,
    showInShortcutsSheet: true,
    shortcutsOrder: 210,
    run: (ctx) => ctx.duplicateDown(),
  },
  {
    id: 'edit.delLine',
    labelKey: 'menuDelLine',
    defaultShortcut: 'Ctrl+Shift+K',
    macShortcut: '⇧⌘K',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 80,
    showInPalette: false,
    showInShortcutsSheet: true,
    shortcutsOrder: 220,
    run: (ctx) => ctx.deleteLine(),
  },
  {
    id: 'format',
    labelKey: 'menuFormatDoc',
    keywords: 'format indent latexindent 格式化 缩进',
    defaultShortcut: 'Shift+Alt+F',
    macShortcut: '⇧⌥F',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 90,
    showInPalette: true,
    paletteOrder: 200,
    showInShortcutsSheet: true,
    shortcutsOrder: 80,
    run: (ctx) => ctx.formatCurrentDocument(),
  },
  {
    id: 'gotodef',
    labelKey: 'menuGotoDef',
    keywords: 'definition goto label ref texlab 转到定义',
    defaultShortcut: 'F12',
    macShortcut: 'F12',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 100,
    showInPalette: true,
    paletteOrder: 210,
    showInShortcutsSheet: true,
    shortcutsOrder: 90,
    run: (ctx) => ctx.gotoDefinitionAtCursor(),
  },
  {
    id: 'togglemath',
    labelKey: 'menuToggleMathMode',
    keywords: 'math inline display 公式 切换',
    defaultShortcut: 'Ctrl+Shift+M',
    macShortcut: '⇧⌘M',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 110,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 260,
    showInShortcutsSheet: true,
    shortcutsOrder: 140,
    run: (ctx) => ctx.toggleMathMode(true),
  },
  {
    id: 'delimgrow',
    labelKey: 'menuDelimGrow',
    keywords: 'delimiter bracket 括号 放大',
    defaultShortcut: 'Alt+]',
    macShortcut: '⌥]',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 120,
    showInPalette: true,
    paletteOrder: 220,
    showInShortcutsSheet: true,
    shortcutsOrder: 150,
    run: (ctx) => ctx.cycleDelimiterSize(1),
  },
  {
    id: 'delimshrink',
    labelKey: 'menuDelimShrink',
    keywords: 'delimiter bracket 括号 缩小',
    defaultShortcut: 'Alt+[',
    macShortcut: '⌥[',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 130,
    showInPalette: true,
    paletteOrder: 230,
    showInShortcutsSheet: true,
    shortcutsOrder: 160,
    run: (ctx) => ctx.cycleDelimiterSize(-1),
  },
  {
    id: 'preamble',
    labelKey: 'menuTogglePreamble',
    keywords: 'fold preamble 导言 折叠',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 140,
    showInPalette: true,
    paletteOrder: 250,
    run: (ctx) => ctx.togglePreambleFold(),
  },
  {
    id: 'edit.object',
    labelKey: 'menuEditObject',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 150,
    showInPalette: false,
    run: (ctx) => ctx.editObjectAtCursor(),
  },
  {
    id: 'overlay',
    labelKey: 'menuOverlay',
    keywords: 'overlay pause beamer 逐步显示',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 160,
    showInPalette: true,
    paletteOrder: 305,
    run: (ctx) => ctx.openBeamerOverlayWorkbench(),
  },
  {
    id: 'snips',
    labelKey: 'menuSnippets',
    keywords: 'snippets 片段',
    category: 'tools',
    menuSlot: 'edit',
    menuOrder: 170,
    showInPalette: true,
    paletteOrder: 420,
    run: (ctx) => ctx.openSnippetManager(),
  },
  {
    id: 'edit.selectAll',
    labelKey: 'menuSelectAll',
    defaultShortcut: 'Ctrl+A',
    macShortcut: '⌘A',
    category: 'edit',
    menuSlot: 'edit',
    menuOrder: 180,
    menuSeparatorBefore: true,
    showInPalette: false,
    run: (ctx) => ctx.selectAll(),
  },
  {
    id: 'edit.contextMenu',
    labelKey: 'menuEdit',
    macShortcut: '⇧F10',
    category: 'edit',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'context',
  },

  // ---- Insert ----
  {
    id: 'bib',
    labelKey: 'menuBib',
    keywords: 'bib cite doi zotero 文献',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 10,
    showInPalette: true,
    paletteOrder: 310,
    run: (ctx) => ctx.openBibliography(),
  },
  {
    id: 'insert.footnote',
    labelKey: 'insert.footnote',
    keywords: 'footnote note 脚注 注释',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 12,
    showInPalette: true,
    paletteOrder: 311,
    run: (ctx) => ctx.insertResearchObject('footnote'),
  },
  {
    id: 'insert.quote',
    labelKey: 'insert.quote',
    keywords: 'quote quotation blockquote 引文 引用 摘录',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 14,
    showInPalette: true,
    paletteOrder: 312,
    run: (ctx) => ctx.insertResearchObject('quote'),
  },
  {
    id: 'figure',
    labelKey: 'menuFigure',
    keywords: 'figure image 多图 图片 插图',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 20,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 275,
    run: (ctx) => ctx.openFigureEditor(),
  },
  {
    id: 'table',
    labelKey: 'menuTable',
    keywords: 'table tabular excel 表格',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 30,
    showInPalette: true,
    paletteOrder: 280,
    run: (ctx) => ctx.openTableEditor(),
  },
  {
    id: 'formula',
    labelKey: 'menuFormula',
    keywords: 'matrix formula align 公式 矩阵',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 40,
    showInPalette: true,
    paletteOrder: 290,
    run: (ctx) => ctx.openFormulaEditor(),
  },
  {
    id: 'tikz',
    labelKey: 'menuTikz',
    keywords: 'tikz draw plot 绘图',
    category: 'insert',
    menuSlot: 'insert',
    menuOrder: 50,
    showInPalette: true,
    paletteOrder: 300,
    run: (ctx) => ctx.openTikzEditor(),
  },

  // ---- View ----
  {
    id: 'view.layoutDual',
    labelKey: 'menuLayoutDual',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 10,
    showInPalette: false,
    checkedWhen: (ctx) => (ctx.settings.windowLayoutMode || 'dual') === 'dual',
    run: (ctx) => ctx.setWindowLayoutMode('dual'),
  },
  {
    id: 'view.layoutSingle',
    labelKey: 'menuLayoutSingle',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 20,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.windowLayoutMode === 'single',
    run: (ctx) => ctx.setWindowLayoutMode('single'),
  },
  {
    id: 'layout-toggle',
    labelKey: 'menuSwitchSingle',
    dynamicLabelKey: (ctx) => (ctx.settings.windowLayoutMode === 'single' ? 'menuSwitchDual' : 'menuSwitchSingle'),
    keywords: 'window layout dual single split 双窗 单窗 分栏 布局',
    category: 'view',
    showInPalette: true,
    paletteOrder: 70,
    run: (ctx) => ctx.toggleWindowLayoutMode(),
  },
  {
    id: 'ipad-remote',
    labelKey: 'app.iosRemote2',
    menuLabelKey: 'app.iosRemote',
    keywords: 'ios ipad remote pair stop 配对 启动 停止 联动',
    defaultShortcut: 'Ctrl+Alt+I',
    macShortcut: '⌘⌥I',
    category: 'view',
    platforms: ['win32', 'macos'],
    menuSlot: 'view',
    menuOrder: 30,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 60,
    macMenuAction: 'ipadRemote',
    modKeySig: 'alt+i',
    enabledWhen: (ctx) => ctx.supportsIpadSharing,
    run: (ctx) => ctx.openIpadRemote(false),
  },
  {
    id: 'focus',
    labelKey: 'menuFocusMode',
    keywords: 'focus zen 专注',
    defaultShortcut: 'F11',
    macShortcut: '⇧⌘F',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 40,
    showInPalette: true,
    paletteOrder: 110,
    showInShortcutsSheet: true,
    shortcutsOrder: 100,
    macMenuAction: 'focus',
    modKeySig: 'shift+f',
    checkedWhen: (ctx) => ctx.focusMode,
    run: (ctx) => ctx.toggleFocusMode(),
  },
  {
    id: 'beamer',
    labelKey: 'menuBeamerMode',
    keywords: 'beamer slides 幻灯片',
    defaultShortcut: 'Ctrl+Alt+B',
    macShortcut: '⌥⌘B',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 50,
    showInPalette: true,
    paletteOrder: 270,
    showInShortcutsSheet: true,
    shortcutsOrder: 110,
    modKeySig: 'alt+b',
    checkedWhen: (ctx) => ctx.isBeamerActive,
    run: (ctx) => ctx.toggleBeamerMode(),
  },
  {
    id: 'reading.back',
    labelKey: 'reading.back',
    defaultShortcut: 'Alt+←',
    macShortcut: '⌥←',
    category: 'view',
    keywords: 'history navigation 历史 上个位置',
    showInPalette: true, paletteOrder: 507, showInShortcutsSheet: true, shortcutsOrder: 117,
    run: (ctx) => { ctx.readingTravel(-1); },
  },
  {
    id: 'reading.forward',
    labelKey: 'reading.forward',
    defaultShortcut: 'Alt+→',
    macShortcut: '⌥→',
    category: 'view',
    keywords: 'history navigation 历史 下个位置',
    showInPalette: true, paletteOrder: 508, showInShortcutsSheet: true, shortcutsOrder: 118,
    run: (ctx) => { ctx.readingTravel(1); },
  },
  {
    id: 'paper-map',
    labelKey: 'map.open',
    keywords: 'Paper Map 论文地图 关系图 结构 引用网络 citations references',
    defaultShortcut: 'Ctrl+Alt+G',
    macShortcut: '⌥⌘G',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 59,
    showInPalette: true,
    paletteOrder: 509,
    showInShortcutsSheet: true,
    shortcutsOrder: 119,
    macMenuAction: 'paperMap',
    modKeySig: 'alt+g',
    checkedWhen: (ctx) => ctx.paperMapOpen,
    run: (ctx) => ctx.togglePaperMap(),
  },
  {
    id: 'outline',
    labelKey: 'menuSidebar',
    keywords: 'outline toc sidebar 大纲',
    defaultShortcut: 'Ctrl+Shift+O',
    macShortcut: '⇧⌘O',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 60,
    showInPalette: true,
    paletteOrder: 510,
    showInShortcutsSheet: true,
    shortcutsOrder: 120,
    macMenuAction: 'sidebar',
    modKeySig: 'shift+o',
    checkedWhen: (ctx) => ctx.isSidebarVisible,
    run: (ctx) => ctx.toggleSidebar(),
  },
  {
    id: 'pin',
    labelKey: 'menuPinRef',
    keywords: 'pin reference theorem 固定查阅 定理',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 70,
    showInPalette: true,
    paletteOrder: 275,
    run: (ctx) => ctx.pinAtCursor(),
  },
  {
    id: 'view.mathPreview',
    labelKey: 'menuMathPreview',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 80,
    menuSeparatorBefore: true,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.mathPreviewEnabled,
    run: (ctx) => ctx.toggleBooleanEditorSetting('mathPreviewEnabled'),
  },
  {
    id: 'view.lineNumbers',
    labelKey: 'menuLineNumbers',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 90,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.showLineNumbers,
    run: (ctx) => ctx.toggleBooleanEditorSetting('showLineNumbers'),
  },
  {
    id: 'view.wordWrap',
    labelKey: 'menuWordWrap',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 100,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.wordWrap,
    run: (ctx) => ctx.toggleBooleanEditorSetting('wordWrap'),
  },
  {
    id: 'view.spotlight',
    labelKey: 'menuSpotlight',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 110,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.spotlightEnabled,
    run: (ctx) => ctx.toggleBooleanEditorSetting('spotlightEnabled'),
  },
  {
    id: 'view.typewriter',
    labelKey: 'menuTypewriter',
    category: 'view',
    menuSlot: 'view',
    menuOrder: 120,
    showInPalette: false,
    checkedWhen: (ctx) => ctx.settings.typewriterMode,
    run: (ctx) => ctx.toggleBooleanEditorSetting('typewriterMode'),
  },
  {
    id: 'view.mainMenu',
    labelKey: 'menuMoreTitle',
    macShortcut: '⌥⌘/',
    category: 'view',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'mainMenu',
  },
  {
    id: 'view.scopeMenu',
    labelKey: 'scopeTitle',
    macShortcut: '⌥⌘S',
    category: 'view',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'scopeMenu',
  },
  {
    id: 'view.switchPane',
    labelKey: 'menuSwitchSingle',
    macShortcut: '⌥⌘↩',
    category: 'view',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'switchPane',
  },

  // ---- Typeset & PDF ----
  {
    id: 'compile',
    labelKey: 'menuCompile',
    keywords: 'compile build tex pdf 编译',
    defaultShortcut: 'Ctrl+T',
    macShortcut: '⌘↩',
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 10,
    showInPalette: true,
    paletteOrder: 10,
    showInShortcutsSheet: true,
    shortcutsOrder: 10,
    macMenuAction: 'compile',
    modKeySig: 't',
    run: (ctx) => ctx.compileCurrentFile(),
  },
  {
    id: 'cleanrebuild',
    labelKey: 'menuCleanRebuild',
    keywords: 'clean cache rebuild 清理 缓存',
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 20,
    showInPalette: true,
    paletteOrder: 190,
    run: (ctx) => ctx.cleanCacheAndRebuild(),
  },
  {
    id: 'synctex',
    labelKey: 'menuForwardSync',
    keywords: 'sync forward pdf alt click 跳转',
    defaultShortcut: 'Ctrl+Alt+J',
    altShortcuts: ["Ctrl+'"],
    macShortcut: "⌘'",
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 30,
    showInPalette: true,
    paletteOrder: 90,
    showInShortcutsSheet: true,
    shortcutsOrder: 30,
    macMenuAction: 'sync',
    modKeySig: 'alt+j',
    altModKeySigs: ["'"],
    run: (ctx) => ctx.triggerForwardSync(),
  },
  {
    id: 'preflight',
    labelKey: 'menuPreflight',
    keywords: 'preflight check lint 体检 检查',
    defaultShortcut: 'Ctrl+Shift+L',
    macShortcut: '⇧⌘L',
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 40,
    showInPalette: true,
    paletteOrder: 120,
    showInShortcutsSheet: true,
    shortcutsOrder: 170,
    modKeySig: 'shift+l',
    run: (ctx) => ctx.openPreflightCheck(),
  },
  {
    id: 'typeset.latexdiff',
    labelKey: 'menuLatexDiff',
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 50,
    showInPalette: false,
    run: (ctx) => ctx.openLatexDiff(),
  },
  {
    id: 'log',
    labelKey: 'menuShowLog',
    keywords: 'log diagnostics 日志',
    category: 'typeset',
    menuSlot: 'typeset',
    menuOrder: 60,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 540,
    run: (ctx) => ctx.showDiagnosticsLog(),
  },
  {
    id: 'env',
    labelKey: 'menuEnvDiag',
    keywords: 'environment diagnose 环境 诊断',
    category: 'tools',
    menuSlot: 'typeset',
    menuOrder: 70,
    showInPalette: true,
    paletteOrder: 430,
    run: (ctx) => ctx.openEnvDiagnostics(),
  },
  {
    id: 'pdf',
    labelKey: 'menuOpenPdf',
    dynamicLabelKey: (ctx) => (ctx.settings.windowLayoutMode === 'single' ? 'menuToggleSplitPdf' : 'menuOpenPdf'),
    keywords: 'pdf preview split 预览 分栏',
    defaultShortcut: 'Ctrl+Shift+P',
    macShortcut: '⇧⌘P',
    category: 'pdf',
    menuSlot: 'typeset',
    menuOrder: 80,
    menuSeparatorBefore: true,
    showInPalette: true,
    paletteOrder: 50,
    showInShortcutsSheet: true,
    shortcutsOrder: 20,
    macMenuAction: 'preview',
    modKeySig: 'shift+p',
    run: (ctx) => ctx.handlePdfButtonClick(),
  },
  {
    id: 'side',
    labelKey: 'menuSideBySide',
    keywords: 'side by side tile 并排',
    category: 'view',
    menuSlot: 'typeset',
    menuOrder: 90,
    showInPalette: true,
    paletteOrder: 80,
    enabledWhen: (ctx) => ctx.settings.windowLayoutMode !== 'single',
    run: (ctx) => ctx.tileSideBySide(),
  },
  {
    id: 'typeset.engineMenu',
    labelKey: 'setDefaultEngine',
    macShortcut: '⌥⌘T',
    category: 'typeset',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'engine',
  },
  {
    id: 'typeset.quickFix',
    labelKey: 'menuShowLog',
    macShortcut: '⇧⌘E',
    category: 'typeset',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'quickFix',
  },
  {
    id: 'point-to-cite',
    labelKey: 'app.pointToCiteFrom',
    keywords: 'point cite ref eqref cref pdf 指向 引用 公式 定理',
    defaultShortcut: 'Ctrl+Alt+R',
    macShortcut: '⌥⌘R',
    category: 'pdf',
    showInPalette: true,
    paletteOrder: 100,
    macMenuAction: 'cite',
    modKeySig: 'alt+r',
    run: (ctx) => ctx.togglePointToCite(),
  },
  {
    id: 'pdf.inverseSync',
    labelKey: 'pdfSourceBtn',
    macShortcut: "⌥⌘'",
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'inverse',
  },
  {
    id: 'pdf.compare',
    labelKey: 'pdfDiffReturn',
    defaultShortcut: 'Shift+B',
    macShortcut: '⇧⌘B',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'compare',
  },
  {
    id: 'pdf.viewMenu',
    labelKey: 'pdfViewBtn',
    macShortcut: '⌥⌘V',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'viewMenu',
  },
  {
    id: 'pdf.moreMenu',
    labelKey: 'menuMoreTitle',
    macShortcut: '⌥⌘.',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'moreMenu',
  },
  {
    id: 'pdf.prevPage',
    labelKey: 'pdfPageInputTitle',
    macShortcut: '⌥⌘[',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'prevPage',
  },
  {
    id: 'pdf.nextPage',
    labelKey: 'pdfPageInputTitle',
    macShortcut: '⌥⌘]',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'nextPage',
  },
  {
    id: 'pdf.navBack',
    labelKey: 'pdfBackTitle',
    macShortcut: '⌥⌘←',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'back',
  },
  {
    id: 'pdf.zoomIn',
    labelKey: 'pdfZoomIn',
    macShortcut: '⌘=',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'zoomIn',
  },
  {
    id: 'pdf.zoomOut',
    labelKey: 'pdfZoomOut',
    macShortcut: '⌘-',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'zoomOut',
  },
  {
    id: 'pdf.zoomActual',
    labelKey: 'setFitActual',
    macShortcut: '⌘0',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'actual',
  },
  {
    id: 'pdf.toggleFit',
    labelKey: 'setFitWidth',
    macShortcut: '⌥⌘0',
    category: 'pdf',
    platforms: ['macos'],
    showInPalette: false,
    macMenuAction: 'fit',
  },

  // ---- Root Menu & Settings ----
  {
    id: 'menu.customize',
    labelKey: 'menus.customize',
    keywords: 'menus settings visibility 自定义菜单 显示 隐藏 正文 右键 插入 编辑 幻灯片',
    category: 'tools',
    showInPalette: true,
    run: ctx => ctx.openSettings('shortcuts'),
  },
  {
    id: 'commandPalette',
    labelKey: 'menuCommandPalette',
    keywords: 'command palette 命令 面板',
    defaultShortcut: 'Ctrl+K',
    macShortcut: '⌘K',
    category: 'tools',
    menuSlot: 'root',
    menuOrder: 10,
    showInPalette: false,
    showInShortcutsSheet: true,
    shortcutsOrder: 70,
    macMenuAction: 'k',
    modKeySig: 'k',
    run: (ctx) => ctx.openCommandPalette('commands'),
  },
  {
    id: 'guide',
    labelKey: 'menuOnboardingGuide',
    keywords: 'guide onboarding 入门 向导',
    category: 'tools',
    menuSlot: 'root',
    menuOrder: 20,
    showInPalette: true,
    paletteOrder: 550,
    run: (ctx) => ctx.openOnboardingGuide(),
  },
  {
    id: 'settings',
    labelKey: 'menuSettings',
    keywords: 'settings preferences 设置',
    defaultShortcut: 'Ctrl+,',
    macShortcut: '⌘,',
    category: 'tools',
    menuSlot: 'root',
    menuOrder: 30,
    showInPalette: true,
    paletteOrder: 560,
    showInShortcutsSheet: true,
    shortcutsOrder: 230,
    macMenuAction: ',',
    modKeySig: ',',
    run: (ctx) => ctx.openSettings('general'),
  },

  // ---- Sync, AI, Review & Extensions Palette Commands ----
  {
    id: 'agent-create-agents-md',
    labelKey: 'agent.cmdCreateAgentsMd',
    keywords: 'ai agent agents.md template 协作规范 模板',
    category: 'ai',
    showInPalette: true,
    paletteOrder: 95,
    run: (ctx) => ctx.createProjectAgentsMd(),
  },
  {
    id: 'sync-publish',
    labelKey: 'engDropboxPublishNow',
    keywords: 'dropbox sync publish pdf 发布 同步目录',
    defaultShortcut: 'Ctrl+Shift+T',
    macShortcut: '⇧⌘T',
    category: 'sync',
    showInPalette: true,
    paletteOrder: 140,
    modKeySig: 'shift+t',
    run: (ctx) => ctx.publishCurrentPdf(),
  },
  {
    id: 'sync-toggle-mode',
    labelKey: 'app.toggleSyncFolderLocal',
    keywords: 'dropbox sync writeback cache 同步 缓存 写回',
    category: 'sync',
    showInPalette: true,
    paletteOrder: 150,
    run: (ctx) => ctx.toggleSyncFolderMode(),
  },
  {
    id: 'sync-diff-last',
    labelKey: 'engDropboxDiffLast',
    keywords: 'dropbox publish diff snapshot 上次发布 修订',
    category: 'sync',
    showInPalette: true,
    paletteOrder: 160,
    run: (ctx) => ctx.openLatexDiff('published'),
  },
  {
    id: 'sync-toggle-custom',
    labelKey: 'app.toggleSyncFolderIsolation',
    keywords: 'dropbox custom sync isolate 标记 同步目录',
    category: 'sync',
    showInPalette: true,
    paletteOrder: 170,
    run: (ctx) => ctx.toggleCustomSyncDir(),
  },
  {
    id: 'sync-check-conflicts',
    labelKey: 'app.checkSyncConflictCopies',
    keywords: 'dropbox conflict copy merge 冲突 副本 合并',
    category: 'sync',
    showInPalette: true,
    paletteOrder: 180,
    run: (ctx) => ctx.checkConflictCopies(),
  },
  {
    id: 'ext-remote-run',
    labelKey: 'engRemoteCompile',
    keywords: 'ssh remote compile server 远程 云端 编译',
    category: 'typeset',
    showInPalette: true,
    paletteOrder: 185,
    enabledWhen: (ctx) => ctx.isExtEnabled('remoteCompile'),
    run: (ctx) => ctx.compileViaRemoteSsh(),
  },
  {
    id: 'ext-remote-cfg',
    labelKey: 'app.configureRemoteSshCompilation',
    keywords: 'ssh remote server config 远程 配置',
    category: 'typeset',
    showInPalette: true,
    paletteOrder: 186,
    enabledWhen: (ctx) => ctx.isExtEnabled('remoteCompile'),
    run: (ctx) => ctx.openRemoteCompileConfig(),
  },
  {
    id: 'comment-add',
    labelKey: 'app.addComment',
    keywords: 'comment note 批注',
    defaultShortcut: 'Ctrl+Alt+M',
    macShortcut: '⌥⌘M',
    category: 'review',
    showInPalette: true,
    paletteOrder: 350,
    modKeySig: 'alt+m',
    run: (ctx) => ctx.openCollabDrawer('comments', true),
  },
  {
    id: 'review-next',
    labelKey: 'cmdNextReviewHunk',
    keywords: 'review hunk next diff 下一处 修订',
    defaultShortcut: 'Alt+]',
    macShortcut: '⌥]',
    category: 'review',
    showInPalette: true,
    paletteOrder: 360,
    enabledWhen: (ctx) => ctx.hasPendingReviewHunks(),
    run: (ctx) => ctx.navigateReviewHunk(1),
  },
  {
    id: 'review-prev',
    labelKey: 'cmdPrevReviewHunk',
    keywords: 'review hunk prev diff 上一处 修订',
    defaultShortcut: 'Alt+[',
    macShortcut: '⌥[',
    category: 'review',
    showInPalette: true,
    paletteOrder: 361,
    enabledWhen: (ctx) => ctx.hasPendingReviewHunks(),
    run: (ctx) => ctx.navigateReviewHunk(-1),
  },
  {
    id: 'review-accept',
    labelKey: 'cmdAcceptReviewHunk',
    keywords: 'review hunk accept diff 接受 修订',
    defaultShortcut: 'Alt+Y',
    macShortcut: '⌥Y',
    category: 'review',
    showInPalette: true,
    paletteOrder: 362,
    enabledWhen: (ctx) => ctx.hasPendingReviewHunks(),
    run: (ctx) => ctx.resolveActiveReviewHunk('accept'),
  },
  {
    id: 'review-reject',
    labelKey: 'cmdRejectReviewHunk',
    keywords: 'review hunk reject diff 拒绝 修订',
    defaultShortcut: 'Alt+N',
    macShortcut: '⌥N',
    category: 'review',
    showInPalette: true,
    paletteOrder: 363,
    enabledWhen: (ctx) => ctx.hasPendingReviewHunks(),
    run: (ctx) => ctx.resolveActiveReviewHunk('reject'),
  },
  {
    id: 'agent-login',
    labelKey: 'app.aiModelsSignIn',
    keywords: 'login auth api key 登录 模型',
    category: 'ai',
    platforms: ['win32', 'macos'],
    showInPalette: true,
    paletteOrder: 390,
    enabledWhen: (ctx) => !ctx.isIpados,
    run: (ctx) => ctx.openAgentDrawer('accounts'),
  },
  {
    id: 'ai-link',
    labelKey: 'localAgent.cmdOpen',
    keywords: 'ai agent mcp local linkage codex claude cursor cli 联动 接入',
    category: 'ai',
    platforms: ['win32', 'macos'],
    showInPalette: true,
    paletteOrder: 400,
    enabledWhen: (ctx) => !ctx.isIpados,
    run: (ctx) => ctx.openSettings('aiLink'),
  },
  {
    id: 'ext-settings',
    labelKey: 'app.extensionsOptionalFeatures',
    keywords: 'extension plugin optional dark theme 扩展 可选 暗色',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 440,
    run: (ctx) => ctx.openSettings('extensions'),
  },
  {
    id: 'ext-themes',
    labelKey: 'app.appearanceThemesCustomCss',
    keywords: 'theme dark palette css nord sepia slate 暗色 主题 色板 自定义',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 445,
    enabledWhen: (ctx) => ctx.isExtEnabled('appearanceThemes'),
    run: (ctx) => ctx.openAppearanceThemes(),
  },
  {
    id: 'ext-snip-packs',
    labelKey: 'app.snippetPacksGlobalProject',
    keywords: 'snippet pack import project json 片段 片段包 导入',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 450,
    enabledWhen: (ctx) => ctx.isExtEnabled('snippetPacks'),
    run: (ctx) => ctx.openSnippetPacks(),
  },
  {
    id: 'ext-wc',
    labelKey: 'wordCount.wordCharacterCount',
    keywords: 'word count stats 字数 词数 统计',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 455,
    enabledWhen: (ctx) => ctx.isExtEnabled('wordCount'),
    run: (ctx) => ctx.openWordCountModal(),
  },
  {
    id: 'ext-patch',
    labelKey: 'app.importUnifiedDiffPatch',
    keywords: 'patch diff import review 补丁 导入 审阅',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 460,
    enabledWhen: (ctx) => ctx.isExtEnabled('patchImport'),
    run: (ctx) => ctx.openPatchImport(),
  },
  {
    id: 'ext-label',
    labelKey: 'labelRef.renameLabelAcrossProject',
    keywords: 'label ref cref rename refactor 标签 重命名',
    defaultShortcut: 'F2',
    macShortcut: 'F2',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 465,
    enabledWhen: (ctx) => ctx.isExtEnabled('labelRefactor'),
    run: (ctx) => ctx.openLabelRefactor(),
  },
  {
    id: 'ext-prof',
    labelKey: 'profile.projectProfilesTexlineJson',
    keywords: 'profile root recipe 项目 配置',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 470,
    enabledWhen: (ctx) => ctx.isExtEnabled('projectProfiles'),
    run: (ctx) => ctx.openProjectProfiles(),
  },
  {
    id: 'ext-sub',
    labelKey: 'app.submissionCleanBundler',
    keywords: 'submission arxiv bundle package 投稿 打包',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 475,
    enabledWhen: (ctx) => ctx.isExtEnabled('submissionBundle'),
    run: (ctx) => ctx.openSubmissionBundle(),
  },
  {
    id: 'ext-cmd-mgr',
    labelKey: 'app.manageCustomCommands',
    keywords: 'custom command script filter 自定义 命令',
    category: 'tools',
    showInPalette: true,
    paletteOrder: 480,
    enabledWhen: (ctx) => ctx.isExtEnabled('customCommands'),
    run: (ctx) => ctx.openCustomCommands(),
  },
];

export const COMMAND_BY_ID: ReadonlyMap<string, CommandDef> = new Map(
  COMMAND_REGISTRY.map((cmd) => [cmd.id, cmd]),
);

/** All macOS native menu action tokens declared in the unified registry. */
export const MAC_MENU_ACTIONS: readonly string[] = COMMAND_REGISTRY
  .map((c) => c.macMenuAction)
  .filter((a): a is string => typeof a === 'string' && a.length > 0);

export function getCommandShortcut(id: string, isMac = false): string {
  const cmd = COMMAND_BY_ID.get(id);
  if (!cmd) return '';
  if (isMac && cmd.macShortcut) return cmd.macShortcut;
  return cmd.defaultShortcut || '';
}

export function getShortcutSheetEntries(isMac = false): { id: string; labelKey: MessageKey; shortcut: string }[] {
  return COMMAND_REGISTRY
    .filter((c) => c.showInShortcutsSheet && (isMac ? (c.macShortcut || c.defaultShortcut) : c.defaultShortcut))
    .sort((a, b) => (a.shortcutsOrder ?? 999) - (b.shortcutsOrder ?? 999))
    .map((c) => ({
      id: c.id,
      labelKey: c.labelKey,
      shortcut: isMac ? (c.macShortcut || c.defaultShortcut!) : c.defaultShortcut!,
    }));
}

export function buildPaletteCommands(ctx: CommandAppHost): CommandItem[] {
  const l = ctx.lang;
  const items: CommandItem[] = COMMAND_REGISTRY
    .filter((cmd) => {
      if (!cmd.run || !(cmd.showInPalette || cmd.menuSlot === 'edit' || cmd.menuSlot === 'insert')) return false;
      if (cmd.enabledWhen && !cmd.enabledWhen(ctx)) return false;
      return true;
    })
    .sort((a, b) => (a.paletteOrder ?? 999) - (b.paletteOrder ?? 999))
    .map((cmd) => {
      const labelKey = cmd.dynamicLabelKey ? cmd.dynamicLabelKey(ctx) : cmd.labelKey;
      const shortcut = cmd.id === 'ipad-remote'
        ? (ctx.isMac ? (cmd.macShortcut || '⌘⌥I') : (cmd.defaultShortcut || 'Ctrl+Alt+I'))
        : (cmd.defaultShortcut || undefined);
      return {
        id: cmd.id,
        label: tr(l, labelKey),
        shortcut,
        keywords: cmd.keywords || '',
        run: () => cmd.run!(ctx),
      };
    });

  if (ctx.isExtEnabled('customCommands')) {
    const mgrIdx = items.findIndex((x) => x.id === 'ext-cmd-mgr');
    const dynItems: CommandItem[] = (ctx.settings.customCommands || []).map((cmd) => ({
      id: `ext-cmd-${cmd.id}`,
      label: `${tr(l, 'customCmd.run')}: ${cmd.name}`,
      keywords: `custom command ${cmd.name} ${cmd.executable}`,
      run: () => ctx.runCustomCommand(cmd),
    }));
    if (mgrIdx >= 0 && dynItems.length) {
      items.splice(mgrIdx + 1, 0, ...dynItems);
    } else {
      items.push(...dynItems);
    }
  }
  return items;
}

export function menuExtras(slot: PersonalMenu, ctx: CommandAppHost): CommandDef[] {
  const prefs = ctx.settings?.menuVisibility;
  if (!prefs) return [];
  return COMMAND_REGISTRY.filter(cmd => prefs[slot + ':' + cmd.id] === true &&
    configurable(cmd) && !menuDefault(slot, cmd) && (!cmd.enabledWhen || cmd.enabledWhen(ctx)));
}

export function getMenuSlotCommands(slot: MainMenuSlot, ctx: CommandAppHost): CommandDef[] {
  const custom = slot === 'edit' || slot === 'insert';
  const list = COMMAND_REGISTRY
    .filter(cmd => cmd.menuSlot === slot && cmd.run && (!cmd.enabledWhen || cmd.enabledWhen(ctx)))
    .sort((a, b) => (a.menuOrder ?? 999) - (b.menuOrder ?? 999));
  if (!custom) return list;
  // A hidden first entry of a group should not also remove its separator.
  const visible: CommandDef[] = [];
  let divider = false;
  for (const cmd of list) {
    divider ||= !!cmd.menuSeparatorBefore;
    if (!menuVisible(ctx.settings?.menuVisibility, slot, cmd)) continue;
    visible.push(divider ? { ...cmd, menuSeparatorBefore: true } : cmd);
    divider = false;
  }
  for (const [i, cmd] of menuExtras(slot, ctx).entries())
    visible.push({ ...cmd, menuSeparatorBefore: i === 0 });
  return visible;
}

const MOD_KEY_LOOKUP: ReadonlyMap<string, CommandDef> = (() => {
  const m = new Map<string, CommandDef>();
  for (const cmd of COMMAND_REGISTRY) {
    if (cmd.modKeySig) m.set(cmd.modKeySig, cmd);
    if (cmd.altModKeySigs) {
      for (const alt of cmd.altModKeySigs) m.set(alt, cmd);
    }
  }
  return m;
})();

/** Capture-phase handler for keyboard-first review hunk navigation (Alt+]/[/Y/N) & Escape preview dismiss. */
export function dispatchCaptureReviewKeydown(ev: KeyboardEvent, ctx: CommandAppHost): void {
  if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ctx.isEditorComposing()) return;
  if (ev.key === 'Escape') ctx.dismissPreviewIfActive();
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  if (ctx.focusMode) return;
  if (ctx.isModalVisible() || ctx.isPaletteVisible()) return;
  const tgt = ev.target as HTMLElement | null;
  if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT')) return;
  if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    if (tgt?.isContentEditable && !tgt.closest('#editor-host .cm-content')) return;
    if (ctx.readingTravel(ev.key === 'ArrowLeft' ? -1 : 1)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    return;
  }
  if (!ctx.hasPendingReviewHunks()) return;
  const keyLow = (ev.key || '').toLowerCase();
  if (ev.code === 'BracketRight' || ev.key === ']') {
    ev.preventDefault(); ev.stopPropagation(); ctx.navigateReviewHunk(1);
  } else if (ev.code === 'BracketLeft' || ev.key === '[') {
    ev.preventDefault(); ev.stopPropagation(); ctx.navigateReviewHunk(-1);
  } else if (ev.code === 'KeyY' || keyLow === 'y') {
    ev.preventDefault(); ev.stopPropagation(); ctx.resolveActiveReviewHunk('accept');
  } else if (ev.code === 'KeyN' || keyLow === 'n') {
    ev.preventDefault(); ev.stopPropagation(); ctx.resolveActiveReviewHunk('reject');
  }
}

/** Bubble-phase global keyboard shortcut dispatcher driven strictly by COMMAND_REGISTRY. */
export function dispatchGlobalKeydown(ev: KeyboardEvent, ctx: CommandAppHost): void {
  if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ctx.isEditorComposing()) return;
  if (ev.key === 'Escape') {
    ctx.handleEscape();
    return;
  }
  if (ev.key === 'F11') {
    ev.preventDefault();
    ctx.toggleFocusMode();
    return;
  }
  if (ev.ctrlKey && ev.key === 'Tab') {
    if (ctx.isModalVisible()) return;
    ev.preventDefault();
    ctx.cycleBuffer(ev.shiftKey ? -1 : 1);
    return;
  }
  if (ev.key === 'Alt' && !ev.ctrlKey && !ev.shiftKey && ctx.focusMode) {
    ctx.toggleFocusBarVisible();
    return;
  }
  if (ev.ctrlKey || ev.metaKey) {
    const prefix = `${ev.shiftKey ? 'shift+' : ''}${ev.altKey ? 'alt+' : ''}`;
    const sig = `${prefix}${ev.key.toLowerCase()}`;
    const codeSig = ev.altKey && /^Key[A-Z]$/.test(ev.code) ? `${prefix}${ev.code.slice(3).toLowerCase()}` : '';
    const cmd = MOD_KEY_LOOKUP.get(sig) || (codeSig ? MOD_KEY_LOOKUP.get(codeSig) : undefined);
    if (!cmd || !cmd.run) return;
    if (cmd.enabledWhen && !cmd.enabledWhen(ctx)) return;
    if (cmd.id === 'ipad-remote') {
      if (!ctx.isModalVisible()) {
        ev.preventDefault();
        ctx.openIpadRemote(true);
      }
      return;
    }
    if (cmd.id === 'collab') {
      ev.preventDefault();
      ctx.toggleCollabDrawer();
      return;
    }
    if (cmd.id === 'agent') {
      ev.preventDefault();
      ctx.toggleAgentDrawer();
      return;
    }
    ev.preventDefault();
    cmd.run(ctx);
  }
}
