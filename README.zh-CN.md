# TeXline

[下载 Windows 便携版 · 7.76 MB](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64.zip) · [下载 macOS 预览版](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [iPhone 与 iPad 源码](apple/README.md#mobile) · [在线试用改稿审阅](https://texline.dev/?lang=zh) · [版本说明](https://github.com/novak382/TeXline/releases/tag/v2.0.1) · [English](README.md)

TeXline 是一款本地 LaTeX 编辑器，提供 Windows 版和 macOS 预览版。论文保存在本机的 `.tex` 文件里。让 AI 润色一段话后，你可以在源码里逐处审阅修改，旁边就是编译好的 PDF。

[![在 TeXline 中逐处审阅 AI 修改建议](docs/media/texline-review-zh.png)](https://texline.dev/?lang=zh)

## AI 改完一段证明，哪些地方值得留下？

比如，你请 AI 把证明写得紧凑些。它删掉了一句重复的话，也顺手把“对充分大的 `n`”改成了“对所有 `n`”。前一处可以接受，后一处却加强了定理的结论。

在 TeXline 里，你可以对照原文，接受第一处，拒绝第二处，再检查 PDF。即使是其他工具直接改写了磁盘上的文件，你也可以把它和手里还没保存的草稿逐处比较，选出要合并的改动。

AI 助手按需开启。可以接入 Codex CLI、Claude Code、Gemini CLI、Ollama 或兼容 OpenAI 的接口。需要在本机推理时，可在 Ollama 中选用本地模型。使用云端模型时，所发送的文本会交给相应服务商处理。

[观看编辑器里的实际改稿过程](https://texline.dev/assets/media/demo_ai_zh.mp4)

## 写论文时

- 读到 `\eqref`，把鼠标停在引用上就能看公式，不用跳出正在写的证明。
- 源码和 PDF 可以并排放在同一窗口，也可以分放在两台显示器上。按 `F11` 收起控件。
- 从电子表格粘贴数据生成 LaTeX 表格，调整多图布局，或拖动 Beamer 幻灯片改变顺序。
- 投稿前，选一份旧稿或一次 Git 提交，用 `latexdiff` 生成标出改动的 PDF。

<details>
<summary>查看源码和 PDF 并排时的界面</summary>

![TeXline 并排显示论文源码与编译后的 PDF](website/assets/media/theme_light-classic_zh.webp)

</details>

## 恢复草稿

意外退出后，从原目录重新启动 TeXline，选择**恢复为副本**。每份草稿都会在独立的未保存标签中打开。请与磁盘上的原稿对照后再保存。

停止输入约 750 毫秒后，TeXline 会安排保存本机草稿。连续输入时约每 3 秒保存一次，最后几秒的修改可能来不及写入。草稿正文存放在程序旁的 WebView2 用户目录（`.webview2-data`），没有单独加密。请勿分享这个目录。

## 在 iPad 上圈改，在 iPhone 上查阅

**TeXline Remote 2.0.1 构建 8** 是一个同时支持 iPhone 和 iPad 的项目。两端都能直接打开本机 PDF，离线阅读和批注。当前提供 [Xcode 构建说明](apple/README.md#mobile)，尚无 App Store 或 TestFlight 下载链接。

- **iPad** 可以显示电脑编译的 PDF，用 Apple Pencil 批注后发回独立副本。接上键盘也能在 iPad 编辑源码，让电脑显示 PDF。
- **iPhone** 可以取阅电脑最新生成的 PDF，搜索、使用目录和书签、选文高亮、写备注，并分享批注副本。旧稿的批注保留在旧稿上。

<p><img src="docs/media/remote/ipad-pencil.png" width="43%" alt="iPad 手写批注" /> &nbsp; <img src="docs/media/remote/iphone-search.png" width="32%" alt="iPhone 搜索论文" /></p>

电脑端安装 Node.js 24 或更高版本，打开已保存的主文稿或 PDF，Mac 按 **⌘⌥I**，Windows 联动版按 **Ctrl+Alt+I**。在「iPad 联动」中选择「配对并记住」，用手机或平板扫码。**上方 Windows 2.0.1 便携包尚不含快捷联动**，需从当前源码构建。

只在可信局域网共享独立项目目录。默认连接为明文，配对凭据允许读写和编译共享目录内的文件。请勿公开二维码或链接。

[联动操作指南](docs/IPAD_REMOTE.md) · [更多截图和使用说明](apple/README.md#mobile)

## macOS 预览版

构建 9 新增六组中英文 [Mac 实录](apple/macOS/Onboarding)，按 ⌘K 搜索「入门指南」即可观看。本次也修复了建议修订无法保存的问题。

[通用版 ZIP](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [发布说明与 SHA-256](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.9) · [从源码构建](apple/README.md)

支持 macOS 14 及以上版本，兼容 Apple 芯片和 Intel。应用使用临时签名，未经 Apple 公证，系统可能阻止首次打开。编译需要安装 [MacTeX](https://tug.org/mactex/)。在「文件 → 授权项目文件夹」中选择文稿所在目录，按 ⌘Return 编译。沙盒版不支持命令行助手、自定义命令和远程编译。

## Windows 第一次使用

1. 系统需为 Windows 10 或 11 x64，并已安装 Microsoft Edge WebView2 Runtime。编译文档还需要本机有 [TeX Live](https://tug.org/texlive/) 或 [MiKTeX](https://miktex.org/)。
2. 下载[标准包](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64.zip)或[完整包](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64-Full.zip)。两者的编辑功能和中英文图文引导相同。完整包另含 12 段离线演示视频，大小为 26.38 MB。
3. 把整个 ZIP 解压到新文件夹，打开 `TeXline.exe`。请把同目录的 `dist/` 和 `WebView2Loader.dll` 一起保留。

当前 Windows 版本未签名。运行前可在 PowerShell 中计算下载包的哈希值，与 [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/v2.0.1/SHA256SUMS) 对照。

```powershell
Get-FileHash .\TeXline-2.0.1-Portable-x64.zip -Algorithm SHA256
```

## 从源码构建 Windows 版

前端使用 TypeScript、CodeMirror 6、KaTeX 和 PDF.js，原生宿主使用 C++20、Win32 和 WebView2。在 Windows 下准备好 Node.js、Python 3.9 及以上版本和 WSL 的 `Ubuntu-24.04` 发行版。构建脚本从 `/usr/lib/mxe/usr/bin` 调用 MXE 的 `x86_64-w64-mingw32.static` 工具链。

```powershell
npm ci
npm run build
python build_native.py
python tools/package_portable.py
```

构建后可运行 `release/TeXline-v2.exe`。最后一条命令会把两个 ZIP 和校验文件写入 `release/packages/2.0.1/`。再次打包时可传入新的输出目录，保留原先的包。

[反馈问题](https://github.com/novak382/TeXline/issues) · [构建和验证记录](docs/BASELINE.md)
