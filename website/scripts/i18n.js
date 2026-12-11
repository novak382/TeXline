export const COPY = {
  en: {
    metaTitle: 'TeXline — LaTeX, with room to think',
    metaDesc:
      'A quiet Windows workspace for LaTeX. Dual windows or twin floating pages, inline AI review, clean cloud sync, and Focus Mode.',
    skip: 'Skip to content',
    navFeatures: 'Features',
    navFocus: 'Focus',
    navThemes: 'Themes',
    navDownload: 'Download',

    heroTitle1: 'LaTeX, with',
    heroTitle2: 'room to think.',
    heroCta: 'Download for Windows',
    heroMeta: 'Windows 10/11 x64 · Free & open source',

    tabAi: 'AI',
    tabSync: 'Sync',
    tabTables: 'Tables',
    tabBeamer: 'Beamer',
    tabDual: 'Windows',

    focusTitle: 'Press F11. Everything vanishes.',

    palTitle: 'Six themes.',

    dlTitle: 'Download TeXline.',
    dlPrimary: 'Download for Windows',
    dlPortable: 'Portable ZIP',
    dlReleaseLink: 'Release & SHA-256',
    dlGithubLink: 'GitHub',
    dlMediaLink: 'Credits',

    footerOverview: 'Overview',
    footerRelease: 'Release',
    footerMedia: 'Credits',
    footerIssues: 'Issues',
  },

  zh: {
    metaTitle: 'TeXline — 安静专注的 LaTeX 写作空间',
    metaDesc:
      '面向论文与 Beamer 讲稿的本地 Windows LaTeX 编辑器。独立双窗或对称双纸页、AI 行内修订、干净的云端同步与专注模式。',
    skip: '跳至正文',
    navFeatures: '功能',
    navFocus: '专注',
    navThemes: '主题',
    navDownload: '下载',

    heroTitle1: '安静写作',
    heroTitle2: '专注每一行 LaTeX',
    heroCta: '下载 Windows 版',
    heroMeta: 'Windows 10/11 x64 · 免费开源',

    tabAi: 'AI 助手',
    tabSync: '同步',
    tabTables: '表格与图',
    tabBeamer: 'Beamer',
    tabDual: '双窗单窗',

    focusTitle: '按 F11，只剩纸面',

    palTitle: '六套主题',

    dlTitle: '下载 TeXline',
    dlPrimary: '下载 Windows 版',
    dlPortable: '便携版 ZIP',
    dlReleaseLink: '版本与校验',
    dlGithubLink: 'GitHub',
    dlMediaLink: '致谢',

    footerOverview: '概览',
    footerRelease: '版本与校验',
    footerMedia: '致谢',
    footerIssues: '反馈',
  },
};

export const THEATRE_SCENES = [
  {
    id: 'ai',
    chapter: 'ai',
    glow: 'rgba(37, 99, 235, 0.085)',
    titleEn: 'AI edits inline.',
    titleZh: 'AI 行内修订',
    bodyEn: 'Review every change before it touches your file.',
    bodyZh: '每处修改逐条确认，不悄悄动你的原稿',
  },
  {
    id: 'sync',
    chapter: 'sync',
    glow: 'rgba(15, 118, 110, 0.085)',
    titleEn: 'Clean cloud sync.',
    titleZh: '干净的云端同步',
    bodyEn: 'Keep temporary files out of Dropbox and OneDrive.',
    bodyZh: '临时文件留在本地，改好后一键发 PDF',
  },
  {
    id: 'tables',
    chapter: 'tables',
    glow: 'rgba(154, 91, 37, 0.085)',
    titleEn: 'Tables and figures, visually.',
    titleZh: '表格与多图',
    bodyEn: 'Paste from Excel or arrange subfigures—always plain LaTeX.',
    bodyZh: '粘贴 Excel 即出三线表，始终写回干净源码',
  },
  {
    id: 'beamer',
    chapter: 'beamer',
    glow: 'rgba(79, 70, 229, 0.11)',
    titleEn: 'Beamer, slide by slide.',
    titleZh: 'Beamer 讲稿',
    bodyEn: 'Drag slides into order and edit beside a live preview.',
    bodyZh: '左侧拖拽调序，单页编辑配实时预览',
  },
  {
    id: 'dual',
    chapter: 'workspace',
    glow: 'rgba(37, 99, 235, 0.085)',
    titleEn: 'Dual windows, or twin pages.',
    titleZh: '双窗，或对称单窗',
    bodyEn: 'Work across two windows or side by side in one.',
    bodyZh: '既能各自独立，也能并排悬浮成双纸页',
  },
];

export const PALETTES = [
  { id: 'light-classic', nameEn: 'Cool Silver', nameZh: '冷白极简', isDark: false, bg: '#ffffff', chrome: '#f7f8fa', accent: '#2563eb', ink: '#0d0f12', glow: 'rgba(37, 99, 235, 0.08)' },
  { id: 'paper-sepia', nameEn: 'Archival Paper', nameZh: '典藏手稿纸', isDark: false, bg: '#f7f3ea', chrome: '#f0eadc', accent: '#9a5b25', ink: '#231e18', glow: 'rgba(154, 91, 37, 0.10)' },
  { id: 'dark-obsidian', nameEn: 'Obsidian Dark', nameZh: '冷调暗色', isDark: true, bg: '#111317', chrome: '#16191f', accent: '#60a5fa', ink: '#e6ebf2', glow: 'rgba(96, 165, 250, 0.12)' },
  { id: 'nord-frost', nameEn: 'Nord Frost', nameZh: '极地冰蓝', isDark: true, bg: '#1b212c', chrome: '#212836', accent: '#88c0d0', ink: '#e5e9f0', glow: 'rgba(136, 192, 208, 0.14)' },
  { id: 'slate-ink', nameEn: 'Slate Ink', nameZh: '暮色石青', isDark: true, bg: '#141923', chrome: '#1a202d', accent: '#818cf8', ink: '#e4e8f4', glow: 'rgba(129, 140, 248, 0.14)' },
  { id: 'forest-night', nameEn: 'Forest Night', nameZh: '松墨夜色', isDark: true, bg: '#121917', chrome: '#17201d', accent: '#34d399', ink: '#e2ede9', glow: 'rgba(52, 211, 153, 0.13)' },
];
