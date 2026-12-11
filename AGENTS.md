# TeXline 项目约定

本文件是 TeXline（独立 Win32 C++20 + WebView2 + TypeScript + CodeMirror 6 + KaTeX + PDF.js 原生架构）唯一的代理约定入口。版本进度与验证记录见 [docs/BASELINE.md](docs/BASELINE.md)。

## 产品与设计红线

- 目标：Windows x64 现代极简、轻量、本地优先的 LaTeX 编辑器，服务后 AI 时代高频外部改稿与人工精修。
- 架构：保留独立源码窗与独立 PDF 窗，不强制合并单窗分栏；不引入常驻后台轮询、冗余常驻工具栏或云端绑定。
- 视觉与文案：
  - 常规模式冷白克制（`#ffffff` 画布、`#f7f8fa` 侧栏、`#0d0f12` 主墨、`#2563eb` 强调），专注模式（`F11`）切换为偏白微暖纸 `#fcfaf6`，收起时零控件（隐藏所有栏位、外部提示条与审阅装饰）。
  - 默认纯等宽代码模式（`Geist Mono` + `Noto Sans SC` `14px / 165%`），导言默认展开，原地公式替换默认关闭。
  - 悬浮层采用真实 Snell 折射液态玻璃（`src/ui/liquidGlass.ts`，二级菜单挂载于 `document.body` `#submenu-portal`）。
  - 全应用中文 UI 文案与原生提示零句号（`。`），术语对齐 VS Code 官方 `zh-cn`，不添加冗余解释文案、括号备注或塑料快捷键胶囊。
- 技术不变量：
  - PDF 100% 忠实于 TeX 编译字体（默认纯白底、`useSystemFonts: false`、离线 `cmaps` 与 `standard_fonts`）。
  - 零轮询 Win32 `ReadDirectoryChangesW` 外部文件监测、SHA-256 原子写盘、一步撤销、绝不静默覆盖 `.tex`。
  - API 密钥经 Windows DPAPI 加密绑定域名并内存清零；Git 调用禁用 `core.hooksPath` 与 `core.fsmonitor`；编译中间产物隔离在 `.texline-cache`。

## 构建、验证与安装

- 构建顺序：先 `npm run build`（`tsc --noEmit && vite build`），再 `python build_native.py`（WSL MXE `x86_64-w64-mingw32.static-g++` 编译 `release/TeXline-v2.exe` 并同步 `release/dist/`）。
- 验证：所有自动化验证仅在独立副本、私有 `--user-data-dir` 与隔离隐藏桌面运行，绝不修改论文原稿、个人设置、前台窗口或强行关闭运行中的 `TeXline.exe`。如实记录隐藏桌面无法替代的物理鼠标、真实输入法、前台 DWM 与双屏场景。
- 安装：确认无运行中 `TeXline.exe` 后保留回退并原子更新至 `D:\TeXworks-Research\`（不新增快捷方式），校验 SHA-256 与 `dist/` 文件数并同步更新 `docs/BASELINE.md`。
- 目录体积硬上限：任务运行期间 `< 10 GB`，交付前 `< 5 GB`（按整个项目目录实测，十进制 GB）。
