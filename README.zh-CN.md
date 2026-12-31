# TeXline

[![AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-2563eb)](LICENSE) · [从源码构建](#从源码构建) · [参与贡献](CONTRIBUTING.md)

[Windows · 4.14 MB](https://github.com/novak382/TeXline/releases/download/windows-v2.3.6-setup/TeXline-2.3.6-Setup-x64.exe) · [Mac · 通用预览版 · 4.65 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/TeXline-2.3.1-macOS-12-Preview.dmg) · [iPad & iPhone · Xcode · 3.95 MB](https://github.com/novak382/TeXline/releases/download/ios-v2.3.1-build.11/TeXline-Remote-2.3.1-iOS-11-Source.zip) · [官网演示](https://texline.dev/?lang=zh) · [更新日志](CHANGELOG.md) · [讨论区](https://github.com/novak382/TeXline/discussions) · [English](README.md)

TeXline 是一款开源、轻量、本地优先的 LaTeX 编辑器，提供 Windows 正式版、macOS 预览版与 iPad / iPhone 联动端。论文保存在本机的 `.tex` 文件里；让 AI 润色一段话后，你可以在源码里逐处审阅修改，旁边就是编译好的 PDF。

[Windows 2.3.6](docs/WINDOWS_RELEASE.md) 内置实时写作和 [PDF Reader](docs/READER.md)。[试用官网示例](https://texline.dev/?lang=zh#collaboration)，演示使用固定文稿，不调用模型。

按 Alt+K 开始实时写作，Codex 的草稿会在光标处出现。默认收到终稿后一次写入，支持撤销。选区内的常见标签、引用或括号结构异常时会转入审阅。Codex 请求会使用账号额度。粘贴已有改稿做本地对照无需调用模型。如需逐处取舍，在「…」下勾选「先审阅」。只附带你有权分享的选区。「快速起草」默认关闭，打开后仅在写作会话内请求当前模型的低推理强度。

**Windows 2.3.6** · [对应源码](https://github.com/novak382/TeXline/tree/192f5359e7e4a84528ad3c5f69c6808daf66d4b6) · [版本与校验](https://texline.dev/release?lang=zh)

Windows 安装程序未签名，Mac 通用预览版未经 Apple 公证。iPhone 和 iPad 提供 Xcode 源码包。

[Paper Map](docs/PAPER_MAP.md) 从章节展开到公式行、图表和文献。源码、PDF 与地图可独立开窗。已有表格只改动能准确定位的单元格。[编辑边界](docs/SCIENTIFIC_RELIABILITY.md) · [MCP](docs/MCP_PAPER_MAP.md)

![Paper Map](website/assets/map/line-relations.png)

[![在 TeXline 中逐处审阅 AI 修改建议](docs/media/texline-review-zh.png)](https://texline.dev/?lang=zh)

## AI 改完一段证明，哪些地方值得留下？

比如，你请 AI 把证明写得紧凑些。它删掉了一句重复的话，也顺手把“对充分大的 `n`”改成了“对所有 `n`”。前一处可以接受，后一处却加强了定理的结论。

在 TeXline 里，你可以对照原文，接受第一处，拒绝第二处，再检查 PDF。即使是其他工具直接改写了磁盘上的文件，你也可以把它和手里还没保存的草稿逐处比较，选出要合并的改动。

AI 助手按需开启。Windows 版与 Mac 直发预览版均可接入 Codex CLI、Claude Code、Gemini CLI、Ollama 或兼容 OpenAI 的接口；也可以在「设置 → AI 联动」按需启用本地回环 MCP v2 / CLI 控制面（`TeXline --mcp` 与 `TeXline ctl`，10 项工具支持双窗光学接管与 `Esc` 零延迟让渡，默认关闭），一键接入 Antigravity、Codex、Claude Code、Claude Desktop 或 Cursor。需要在本机推理时，可在 Ollama 中选用本地模型；使用云端模型时，所发送的文本会交给相应服务商处理。

## 从 PDF 回到源码

编译两次后将焦点放在 PDF 上，按 **Shift+B** 查看叠影对比——红色表示上一版内容，蓝色表示本次编译内容，也可以切换到**卷帘**逐行核对版面与换页变化。

双击 PDF 正文即可通过 SyncTeX 跳回对应源码，源码中按 **Alt+Click** 或 **Ctrl+Alt+J** 可正向跳至 PDF。要引用已标记的公式，先把光标留在源码中，按住 **Ctrl+Shift** 点击 PDF 里的公式即可自动插入 `\eqref{...}`（或按 **Ctrl+Alt+R** 开启指向引用）。

## 写论文时

- 读到 `\eqref`，把鼠标停在引用上就能看公式，不用跳出正在写的证明。
- 源码和 PDF 可以分放在两台显示器上，也可以并排放在同一窗口。按 `F11`（Mac 按 `⇧⌘F`）进入专注模式。
- 从电子表格粘贴数据生成 LaTeX 表格，调整多图布局，或拖动 Beamer 幻灯片调整顺序。
- 投稿前，选一份旧稿或一次 Git 提交，用 `latexdiff` 生成标出改动的对比 PDF。

<details>
<summary>查看源码和 PDF 并排时的界面</summary>

![TeXline 并排显示论文源码与编译后的 PDF](docs/media/theme_light-classic_zh.webp)

</details>

## 在 iPad 与 iPhone 上联动写作和批注

在可信局域网内配合 [TeXline Remote（构建 11）](https://github.com/novak382/TeXline/releases/tag/ios-v2.3.1-build.11) 使用。在 iPad 上可以编辑源码并触发电脑编译，也可以用 Apple Pencil 手写批注并发回独立的 `*-review-*.pdf` 副本；在 iPhone 上可离线或联动阅读与批注 PDF。

<img src="docs/media/remote/ipad-pencil.png" width="43%" alt="iPad 手写批注" />

Windows 采用原生 Winsock2，Mac 采用 Swift Network.framework，两端均无需另装 Node.js。打开已保存的文稿，Windows 按 **Ctrl+Alt+I**，Mac 按 **⌘⌥I**，选择「配对并记住」后用 iPad 或 iPhone 扫码。

只在可信局域网共享独立项目目录。默认连接为明文，配对凭据允许读写和编译共享目录内的文件，请勿公开二维码或配对链接。

[iOS 源码发布与 SHA-256](https://github.com/novak382/TeXline/releases/tag/ios-v2.3.1-build.11) · [详细联动指南](docs/IPAD_REMOTE.md)

## 下载与校验

### Windows（10 / 11 x64）

1. 系统需已安装 Microsoft Edge WebView2 Runtime；本地编译需安装 [TeX Live](https://tug.org/texlive/) 或 [MiKTeX](https://miktex.org/)。
2. 下载 [TeXline-2.3.6-Setup-x64.exe](https://github.com/novak382/TeXline/releases/download/windows-v2.3.6-setup/TeXline-2.3.6-Setup-x64.exe)（`4.14 MB`），并与 [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/windows-v2.3.6-setup/SHA256SUMS) 核对哈希。
3. 双击运行单用户安装程序（无需管理员权限），安装后从开始菜单启动。已内置 MCP v2 双窗光学接管、跨窗光学 SyncTeX 光束、液态玻璃公式气泡、原生 Winsock2 快捷联动、纯矢量入门引导与完整离线 PDF.js 字体。

```powershell
Get-FileHash .\TeXline-2.3.6-Setup-x64.exe -Algorithm SHA256
```

[Windows 2.3.6 · SHA-256](https://texline.dev/release#downloads) · [Mac 2.3.1 · SHA-256](https://texline.dev/release#mac)

### macOS（14+ · Apple 芯片与 Intel）

1. 本地排版需安装 [MacTeX](https://tug.org/mactex/)。
2. 下载适用于 Apple 芯片和 Intel 的[DMG](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/TeXline-2.3.1-macOS-12-Preview.dmg) · [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/SHA256SUMS)
3. 打开镜像将 TeXline 拖入「应用程序」。已内置快捷联动（`Swift Network.framework`）、六组中英文 SVG 动画（按 `⌘K` 观看）、本地命令行 AI 助手、自定义命令与 SSH 编译。

> 安装前请核对校验值。Mac 预览版采用临时签名，系统可能阻止打开。

## 草稿恢复与支持

- **草稿恢复**：意外退出后重新打开 TeXline，选择「恢复为副本」即可核对本机自动保存的检查点。
- **常用入口**：[更新日志](CHANGELOG.md) · [隐私说明与排查](docs/SUPPORT.md) · [反馈问题](https://github.com/novak382/TeXline/issues) · [讨论区](https://github.com/novak382/TeXline/discussions) · [官网校验页](https://texline.dev/release.html)

## 从源码构建

本仓库包含 Windows 原生宿主、共享编辑器、macOS 和 iOS 客户端、本地联动服务、MCP、测试和官网。使用 Node.js 22 或 24、npm 与 Python 3.10+，在仓库根目录运行以下命令。

```sh
npm ci
npm run build
```

Windows 桌面版还需 WebView2 SDK 和 C++20 工具链。配置好 [Windows 构建环境](CONTRIBUTING.md#windows) 后运行以下命令。

```sh
python tools/fetch_webview2.py
python build_native.py
```

产物在 `release/`。另见 [Apple 构建指南](apple/README.md)、[参与贡献](CONTRIBUTING.md) 与 [第三方声明](ACKNOWLEDGEMENTS.md)。

## 许可

版权所有 © 2026 Jieyang Hu 及各权利人。除另有标明外，本仓库中的 TeXline 原创代码和文档按 [GNU AGPL 第 3 版](LICENSE)（仅此版本，`AGPL-3.0-only`）发布，不提供担保。

[名称与标志](TRADEMARK.md) 单独管理。第三方组件沿用各自许可。论文和研究成果的权利归各自权利人。开源前发布的安装包和归档仍适用随附条款，见[历史许可](docs/licenses/Legacy-Personal-Research.txt)。
