# TeXline

[下载 Windows 便携版 · 7.91 MB](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-quick-connect.2/TeXline-2.0.1-Portable-x64.zip) · [下载 macOS 预览版](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [iOS 源码](apple/README.md#mobile) · [官网演示](https://texline.dev/?lang=zh) · [版本说明](https://github.com/novak382/TeXline/releases/tag/windows-v2.0.1-quick-connect.2) · [English](README.md)

TeXline 是一款本地 LaTeX 编辑器，提供 Windows 版和 macOS 预览版。论文保存在本机的 `.tex` 文件里。让 AI 润色一段话后，你可以在源码里逐处审阅修改，旁边就是编译好的 PDF。

[![在 TeXline 中逐处审阅 AI 修改建议](docs/media/texline-review-zh.png)](https://texline.dev/?lang=zh)

## AI 改完一段证明，哪些地方值得留下？

比如，你请 AI 把证明写得紧凑些。它删掉了一句重复的话，也顺手把“对充分大的 `n`”改成了“对所有 `n`”。前一处可以接受，后一处却加强了定理的结论。

在 TeXline 里，你可以对照原文，接受第一处，拒绝第二处，再检查 PDF。即使是其他工具直接改写了磁盘上的文件，你也可以把它和手里还没保存的草稿逐处比较，选出要合并的改动。

AI 助手按需开启。Windows 版可以接入 Codex CLI、Claude Code、Gemini CLI、Ollama 或兼容 OpenAI 的接口。需要在本机推理时，可在 Ollama 中选用本地模型。使用云端模型时，所发送的文本会交给相应服务商处理。

## 从 PDF 回到源码

在 Windows 版中，编译两次后将焦点放在 PDF 上。按 **Shift+B** 查看叠影，红色表示上一版的内容，蓝色表示这次编译的内容。想逐行看版面变化，可以切换到卷帘对比。

双击 PDF 的正文即可借助 SyncTeX 跳回相应源码。要引用一个已标记的公式，先把插入点留在源码中，再按住 **Ctrl+Shift** 点击公式。TeXline 会根据标签插入引用，例如 `\eqref{eq:orbit}`。也可以用 **Ctrl+Alt+R** 开启指向引用。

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

## iOS 联动

在 iPadOS 17 或更新版本上使用 [TeXline Remote 构建 8](apple/README.md#mobile)，需用 Xcode 构建。可以在 iPad 上编辑源码、让电脑编译，也可以用 Apple Pencil 手写批注，发回一份独立的 PDF 副本。

<img src="docs/media/remote/ipad-pencil.png" width="43%" alt="iPad 手写批注" />

两个 Windows 下载包和 Mac 预览版都支持快捷联动。Windows 完整包自带运行时，便携版和 Mac 构建 9 需另装 Node.js 24 或更高版本。打开已保存的文稿。Windows 按 **Ctrl+Alt+I**，Mac 按 **⌘⌥I**，选择「配对并记住」后用 iPad 扫码。

只在可信局域网共享独立项目目录。默认连接为明文，配对凭据允许读写和编译共享目录内的文件。请勿公开二维码或链接。

[联动操作指南](docs/IPAD_REMOTE.md) · [更多截图和使用说明](apple/README.md#mobile)

## macOS 预览版

构建 9 新增六组中英文 [Mac 实录](apple/macOS/Onboarding)，按 ⌘K 搜索「入门指南」即可观看。本次也修复了建议修订无法保存的问题。

[通用版 ZIP](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [发布说明与 SHA-256](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.9) · [从源码构建](apple/README.md)

支持 macOS 14 及以上版本，兼容 Apple 芯片和 Intel。应用使用临时签名，未经 Apple 公证，系统可能阻止首次打开。编译需要安装 [MacTeX](https://tug.org/mactex/)。在「文件 → 授权项目文件夹」中选择文稿所在目录，按 ⌘Return 编译。沙盒版不支持命令行助手、自定义命令和远程编译。

## Windows 第一次使用

1. 系统需为 Windows 10 或 11 x64，并已安装 Microsoft Edge WebView2 Runtime。编译文档还需要本机有 [TeX Live](https://tug.org/texlive/) 或 [MiKTeX](https://miktex.org/)。
2. 下载[标准包](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-quick-connect.2/TeXline-2.0.1-Portable-x64.zip)或[完整包](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-quick-connect.2/TeXline-2.0.1-Portable-x64-Full.zip)。两者的编辑功能和中英文图文引导相同。完整包另含联动运行时和 12 段离线演示视频，大小为 61.56 MB。
3. 把整个 ZIP 解压到新文件夹，打开 `TeXline.exe`。请把同目录的 `dist/` 和 `WebView2Loader.dll` 一起保留。

当前 Windows 版本未签名。运行前可在 PowerShell 中计算下载包的哈希值，与 [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-quick-connect.2/SHA256SUMS) 对照。

```powershell
Get-FileHash .\TeXline-2.0.1-Portable-x64.zip -Algorithm SHA256
```

## 从源码构建 Windows 版

前端使用 TypeScript、CodeMirror 6、KaTeX 和 PDF.js，原生宿主使用 C++20、Win32 和 WebView2。在 Windows 下准备好 Node.js、Python 3.9 及以上版本和 WSL 的 `Ubuntu-24.04` 发行版。构建脚本从 `/usr/lib/mxe/usr/bin` 调用 MXE 的 `x86_64-w64-mingw32.static` 工具链。

```powershell
npm ci
npm run build
python build_native.py
curl.exe -fL https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip -o release/node-win-x64.zip
python tools/package_portable.py --node-zip release/node-win-x64.zip
```

构建后可运行 `release/TeXline-v2.exe`。最后一条命令会把两个 ZIP 和校验文件写入 `release/packages/2.0.1/`。再次打包时可传入新的输出目录，保留原先的包。

[反馈问题](https://github.com/novak382/TeXline/issues) · [构建和验证记录](docs/BASELINE.md)

## 使用许可

个人可为非商业研究、学习和评估查阅、构建、运行并在本地修改 TeXline。未经另行许可，不得再分发、上架应用商店或商用。用户的论文和研究成果不受此许可约束。详见 [LICENSE](LICENSE)，第三方组件保留各自的许可。
