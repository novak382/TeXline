# TeXline v2

[English](README.md) · [高清演示视频 (MP4)](docs/media/TeXline-v2-showcase.mp4)

面向学术论文与 Beamer 讲稿的现代、极简、本地原生 Windows x64 LaTeX 编辑器。**全新独立架构，不再基于 TeXworks 或 Qt。**

- **底层架构：** 原生 Win32 C++20 宿主 + WebView2 (`Chromium / Skia / DirectWrite`) + TypeScript + CodeMirror 6 + KaTeX + PDF.js（完整运行时约 11.5 MB）
- **克制原则：** 100% 本地离线运行，无内置 AI 与云端依赖，默认关闭补全，无常驻轮询与多余工具栏。

![TeXline v2.3 界面演示](docs/media/TeXline-v2-showcase.gif)

## 主要能力（v2.3）

- **冷峻无胶囊常规态 × 冬夜暖灯专注模式：** 常规态采用冷冽中性灰白（`#f7f8fa` 顶栏/侧栏、`#ffffff` 纯白画布、`#0d0f12` 碳黑主墨与冷钴蓝数学定界），单标题栏纯图标、下划线页签、开放式导言行且全局去鼓胀胶囊；仅在 `F11` 专注模式切换为冬夜暖灯手稿纸与暖墨氛围，收起零控件。默认保持连续源码流与不断裂的定理左轨（原位 Live Math 可在设置按需开启）。
- **外部改稿零轮询同步与逐块审阅合并：** 基于 Win32 `ReadDirectoryChangesW` 实时监测外部文件变化；干净缓冲区自动同步并保持卷动与光标位、支持状态栏一键逐块复核或撤销；有本地改动时进入逐块三选一合并审阅。
- **导言自定义宏自动注入预览与高效排版：** 解析导言与本地 `\input` 宏定义自动注入 KaTeX 块下预览与公式工作台；提供 `Alt+]` / `Alt+[` 六级括号尺寸循环、剪贴板 `Ctrl+V` 贴图归档、拖拽素材智能插入，以及导言条魔术引擎微控制与一键清理缓存重编。
- **独立纯白 PDF 双窗与 Pro 阅读工具：** 100% TeX 原样字体保真、离屏双缓冲无白闪重编、保存/停顿静默编译（可选）、项目级双窗位置与阅读记忆、柔和夜间护眼反色、以及 `Alt` 2.5 倍真实矢量高清放大镜。
- **本地稿件体检与一键 `latexdiff`：** `Ctrl+Shift+L` 毫秒级检查引用/图片/数学算子/引号/`% TODO` 并提供安全自动修复；内置 `latexdiff` 红蓝修订稿生成（Git 历史或本地旧稿，缓存目录隔离编译）。
- **按需情境工作台与学术全流程：** 表格（Excel 粘贴）、矩阵/公式、多图、TikZ 画布、定理固定 PDF 查阅、Beamer 幻灯片模式、无损 BibTeX/DOI/Zotero、Git 逐块暂存、实时中英双语切换与零控件微暖手稿纸专注模式。

## 构建

```powershell
# 1. 构建前端（TypeScript + Vite）
npm install
npm run build

# 2. 构建原生 Win32 C++20 宿主（WSL Ubuntu + MXE mingw-w64，并自动同步 release/dist/）
python build_native.py
```

构建产物位于 `release/TeXline-v2.exe`、`release/WebView2Loader.dll` 与 `release/dist/`。
