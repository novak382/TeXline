import type { AppSettings } from '../../bridge/nativeBridge';

export type ExtensionCategory = 'writing' | 'project' | 'pdf' | 'tools';

export interface ExtensionItemMeta {
  id: string;
  category: ExtensionCategory;
  nameZh: string;
  nameEn: string;
  keywords: string;
  settingKey?: keyof AppSettings;
  extensionKey?: string;
  hasConfig?: boolean;
}

export const EXTENSION_CATALOG: ExtensionItemMeta[] = [
  // Writing
  { id: 'appearanceThemes', category: 'writing', nameZh: '外观主题与自定义 CSS（暗色 / 色板）', nameEn: 'Appearance Themes & Custom CSS', keywords: 'theme dark palette css nord sepia slate forest 暗色 暗黑 色板 主题 外观 自定义', extensionKey: 'appearanceThemes', hasConfig: true },
  { id: 'snippetPacks', category: 'writing', nameZh: '可导入 / 按项目启用代码片段包', nameEn: 'Importable & Per-Project Snippet Packs', keywords: 'snippet pack import project json vscode 片段 代码 片段包 导入 按项目', extensionKey: 'snippetPacks', hasConfig: true },
  { id: 'mathPreview', category: 'writing', nameZh: '光标行下公式预览', nameEn: 'In-Flow Math Preview', keywords: 'math katex preview 公式 预览 实时', settingKey: 'mathPreviewEnabled' },
  { id: 'contextChips', category: 'writing', nameZh: '光标上下文浮钮', nameEn: 'Ambient Context Chips', keywords: 'chip float tikz table 浮钮 快捷 上下文', settingKey: 'contextChipsEnabled' },
  { id: 'wordCount', category: 'writing', nameZh: '字数与篇幅统计', nameEn: 'Word & Character Count', keywords: 'word count stats 字数 词数 篇幅 统计', extensionKey: 'wordCount' },
  { id: 'editorHoverPeek', category: 'writing', nameZh: '源码引用悬停预读', nameEn: 'Source Reference Hover', keywords: 'hover ref eqref cite 悬停 预读 源码', settingKey: 'editorHoverPeekEnabled' },
  { id: 'autoSlides', category: 'writing', nameZh: 'Beamer 自动进入幻灯片模式', nameEn: 'Auto-Enter Beamer Mode', keywords: 'beamer slides 幻灯片 自动', settingKey: 'autoDetectSlides' },

  // Project
  { id: 'projectProfiles', category: 'project', nameZh: '项目配置档 (.texline.json)', nameEn: 'Project Profiles (.texline.json)', keywords: 'profile root recipe .texline.json 项目 配置 配方 多根', extensionKey: 'projectProfiles', hasConfig: true },
  { id: 'labelRefactor', category: 'project', nameZh: '跨文件标签语义重命名', nameEn: 'Cross-File Label Rename', keywords: 'label ref cref rename refactor f2 标签 重命名 重构', extensionKey: 'labelRefactor' },
  { id: 'submissionBundle', category: 'project', nameZh: '投稿干净打包与依赖检查', nameEn: 'Submission Clean Bundler', keywords: 'arxiv journal submission bundle package 投稿 打包 依赖', extensionKey: 'submissionBundle', hasConfig: true },
  { id: 'texlab', category: 'project', nameZh: 'TeXLab 语言服务器 (LSP)', nameEn: 'TeXLab Language Server (LSP)', keywords: 'texlab lsp language server 语言 服务 补全', settingKey: 'texlabEnabled' },

  // PDF
  { id: 'pdfHoverPreview', category: 'pdf', nameZh: 'PDF 超链接悬停裁剪预读', nameEn: 'PDF Link Hover Preview', keywords: 'pdf hover link preview 超链接 悬停 预读', settingKey: 'pdfHoverPreviewEnabled' },

  // Tools
  { id: 'customCommands', category: 'tools', nameZh: '自定义外部命令与文本滤镜', nameEn: 'Custom Commands & Filters', keywords: 'custom command cli script python filter 自定义 命令 脚本 滤镜', extensionKey: 'customCommands', hasConfig: true },
  { id: 'remoteCompile', category: 'tools', nameZh: 'SSH 远程编译（云主机 / 实验室服务器）', nameEn: 'Remote SSH Compilation', keywords: 'ssh remote cloud server compile 远程 云端 服务器 编译', extensionKey: 'remoteCompile', hasConfig: true },
  { id: 'patchImport', category: 'tools', nameZh: '外部补丁 (.patch) 导入审阅', nameEn: 'Unified Diff / Patch Import', keywords: 'patch diff unified review track changes 补丁 导入 审阅', extensionKey: 'patchImport', hasConfig: true },
  { id: 'statusReview', category: 'tools', nameZh: '状态栏显示审阅入口', nameEn: 'Show Review in Status Bar', keywords: 'review statusbar 审阅 状态栏', settingKey: 'showStatusReview' },
  { id: 'statusAi', category: 'tools', nameZh: '状态栏显示 AI 入口', nameEn: 'Show AI in Status Bar', keywords: 'ai agent statusbar 助手 状态栏', settingKey: 'showStatusAi' },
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
