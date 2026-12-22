import type { AppSettings } from '../../bridge/nativeBridge';
import type { MessageKey } from '../../ui/i18n';

export type ExtensionCategory = 'writing' | 'project' | 'pdf' | 'tools';

export interface ExtensionItemMeta {
  id: string;
  category: ExtensionCategory;
  nameKey: MessageKey;
  keywords: string;
  settingKey?: keyof AppSettings;
  extensionKey?: string;
  hasConfig?: boolean;
}

export const EXTENSION_CATALOG: ExtensionItemMeta[] = [
  // Writing
  { id: 'appearanceThemes', category: 'writing', nameKey: 'ext.appearanceThemes', keywords: 'theme dark palette css nord sepia slate forest 暗色 暗黑 色板 主题 外观 自定义', extensionKey: 'appearanceThemes', hasConfig: true },
  { id: 'snippetPacks', category: 'writing', nameKey: 'ext.snippetPacks', keywords: 'snippet pack import project json vscode tikz math 片段 代码 片段包 导入 按项目', extensionKey: 'snippetPacks', hasConfig: true },
  { id: 'mathPreview', category: 'writing', nameKey: 'ext.mathPreview', keywords: 'math katex preview 公式 预览 实时', settingKey: 'mathPreviewEnabled' },
  { id: 'contextChips', category: 'writing', nameKey: 'ext.contextChips', keywords: 'chip float tikz table 浮钮 快捷 上下文', settingKey: 'contextChipsEnabled' },
  { id: 'wordCount', category: 'writing', nameKey: 'ext.wordCount', keywords: 'word count stats 字数 词数 篇幅 统计', extensionKey: 'wordCount' },
  { id: 'editorHoverPeek', category: 'writing', nameKey: 'ext.editorHoverPeek', keywords: 'hover ref eqref cite 悬停 预读 源码', settingKey: 'editorHoverPeekEnabled' },
  { id: 'autoSlides', category: 'writing', nameKey: 'ext.autoSlides', keywords: 'beamer slides 幻灯片 自动', settingKey: 'autoDetectSlides' },

  // Project
  { id: 'projectProfiles', category: 'project', nameKey: 'ext.projectProfiles', keywords: 'profile root recipe .texline.json 项目 配置 配方 多根', extensionKey: 'projectProfiles', hasConfig: true },
  { id: 'labelRefactor', category: 'project', nameKey: 'ext.labelRefactor', keywords: 'label ref cref rename refactor f2 标签 重命名 重构', extensionKey: 'labelRefactor' },
  { id: 'submissionBundle', category: 'project', nameKey: 'ext.submissionBundle', keywords: 'arxiv journal submission bundle package 投稿 打包 依赖', extensionKey: 'submissionBundle', hasConfig: true },
  { id: 'texlab', category: 'project', nameKey: 'ext.texlab', keywords: 'texlab lsp language server 语言 服务 补全', settingKey: 'texlabEnabled' },

  // PDF
  { id: 'pdfHoverPreview', category: 'pdf', nameKey: 'ext.pdfHoverPreview', keywords: 'pdf hover link preview 超链接 悬停 预读', settingKey: 'pdfHoverPreviewEnabled' },

  // Tools
  { id: 'customCommands', category: 'tools', nameKey: 'ext.customCommands', keywords: 'custom command cli script python filter 自定义 命令 脚本 滤镜', extensionKey: 'customCommands', hasConfig: true },
  { id: 'remoteCompile', category: 'tools', nameKey: 'ext.remoteCompile', keywords: 'ssh remote cloud server compile 远程 云端 云主机 实验室 服务器 编译', extensionKey: 'remoteCompile', hasConfig: true },
  { id: 'patchImport', category: 'tools', nameKey: 'ext.patchImport', keywords: 'patch diff unified review track changes 补丁 导入 审阅', extensionKey: 'patchImport', hasConfig: true },
  { id: 'statusReview', category: 'tools', nameKey: 'ext.statusReview', keywords: 'review statusbar 审阅 状态栏', settingKey: 'showStatusReview' },
  { id: 'statusAi', category: 'tools', nameKey: 'ext.statusAi', keywords: 'ai agent statusbar 助手 状态栏', settingKey: 'showStatusAi' },
];

export function isExtensionItemEnabled(settings: AppSettings, item: ExtensionItemMeta): boolean {
  if (item.settingKey) return Boolean((settings as any)[item.settingKey]);
  if (item.extensionKey) return Boolean(settings.enabledExtensions?.[item.extensionKey]);
  return false;
}

export function setExtensionItemEnabled(settings: AppSettings, item: ExtensionItemMeta, enabled: boolean): void {
  if (item.settingKey) {
    (settings as any)[item.settingKey] = enabled;
  } else if (item.extensionKey) {
    settings.enabledExtensions = { ...(settings.enabledExtensions || {}), [item.extensionKey]: enabled };
  }
}

export const MINIMAL_RESET_PATCH: Partial<AppSettings> = {
  mathPreviewEnabled: false,
  contextChipsEnabled: false,
  autoDetectSlides: true,
  texlabEnabled: false,
  showStatusReview: false,
  showStatusAi: true,
  darkTheme: false,
  themePalette: 'light-classic',
  customCss: '',
  completionMode: 'off',
  enabledExtensions: {},
};
