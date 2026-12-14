# TeXline

[下载 Windows 安装程序 · 48.62 MB](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/TeXline-2.0.1-Setup-x64.exe) · [下载 macOS DMG 预览版 · 104.00 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.10/TeXline-2.0.1-macOS-10-Preview.dmg) · [iOS 源码 · 33.66 MB](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9) · [官网演示](https://texline.dev/?lang=zh) · [版本说明](https://github.com/novak382/TeXline/releases/tag/windows-v2.0.1-setup) · [English](README.md)

TeXline 是一款本地 LaTeX 编辑器，提供 Windows 版和 macOS 预览版。论文保存在本机的 `.tex` 文件里。让 AI 润色一段话后，你可以在源码里逐处审阅修改，旁边就是编译好的 PDF。

[![在 TeXline 中逐处审阅 AI 修改建议](docs/media/texline-review-zh.png)](https://texline.dev/?lang=zh)

## AI 改完一段证明，哪些地方值得留下？

比如，你请 AI 把证明写得紧凑些。它删掉了一句重复的话，也顺手把“对充分大的 `n`”改成了“对所有 `n`”。前一处可以接受，后一处却加强了定理的结论。

在 TeXline 里，你可以对照原文，接受第一处，拒绝第二处，再检查 PDF。即使是其他工具直接改写了磁盘上的文件，你也可以把它和手里还没保存的草稿逐处比较，选出要合并的改动。

AI 助手按需开启。Windows 版与 Mac 直发预览版均可接入 Codex CLI、Claude Code、Gemini CLI、Ollama 或兼容 OpenAI 的接口。需要在本机推理时，可在 Ollama 中选用本地模型。使用云端模型时，所发送的文本会交给相应服务商处理。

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

停止输入约 750 毫秒后，TeXline 会安排保存本机草稿。连续输入时约每 3 秒保存一次，最后几秒的修改可能来不及写入。草稿正文存放在当前 Windows 用户的本机目录（`%LOCALAPPDATA%\TeXline\User Data`），没有单独加密。请勿分享这个目录。

## iOS 联动

在 iPadOS 和 iOS 17 或更新版本上使用 [TeXline Remote 构建 9](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9)，需用 Xcode 构建。在 iPad 上可以编辑源码、让电脑编译，也可以用 Apple Pencil 手写批注并发回独立的 PDF 副本；在 iPhone 上可离线或联动阅读与批注 PDF。

<img src="docs/media/remote/ipad-pencil.png" width="43%" alt="iPad 手写批注" />

Windows 安装程序与 [Mac 预览版构建 10](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.10) 均已内置快捷联动运行时，无需另装 Node.js。打开已保存的文稿，Windows 按 **Ctrl+Alt+I**，Mac 按 **⌘⌥I**，选择「配对并记住」后用 iPad 或 iPhone 扫码。

只在可信局域网共享独立项目目录。默认连接为明文，配对凭据允许读写和编译共享目录内的文件。请勿公开二维码或链接。

[iOS 源码发布与 SHA-256](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9) · [联动操作指南](docs/IPAD_REMOTE.md) · [更多截图和使用说明](apple/README.md#mobile)

## macOS 预览版

构建 10 提供拖入「应用程序」的 DMG 安装镜像，已内置快捷联动所需的 `Node.js 24.24.0` 与六组中英文 [Mac 实录](apple/macOS/Onboarding)（按 **⌘K** 搜索「入门指南」观看），并完整支持本地命令行 AI 助手、自定义命令和 SSH 远程编译。

[DMG 预览版 · 104.00 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.10/TeXline-2.0.1-macOS-10-Preview.dmg) · [发布说明与 SHA-256](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.10) · [构建直发 DMG](apple/DIRECT.md) · [沙盒版构建说明](apple/README.md)

支持 macOS 14 及以上版本，兼容 Apple 芯片和 Intel。本地排版需安装 [MacTeX](https://tug.org/mactex/)。应用使用临时签名，尚未经过 Apple 公证；首次打开若被拦截，可在「系统设置 → 隐私与安全性」中点击「仍要打开」，或按上方文档从源码自行构建。

## Windows 第一次使用

1. 系统需为 Windows 10 或 11 x64，并已安装 Microsoft Edge WebView2 Runtime。编译文档还需要本机有 [TeX Live](https://tug.org/texlive/) 或 [MiKTeX](https://miktex.org/)。
2. 下载 [Windows 安装程序](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/TeXline-2.0.1-Setup-x64.exe)（48.62 MB）。当前安装程序未签名，请用下方命令计算 SHA-256，与 [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/SHA256SUMS) 核对。
3. 关闭 TeXline，双击 EXE 安装，随后从开始菜单打开。快捷联动与 12 段离线演示均已内置。无需管理员权限。

升级时再次运行安装程序。在 Windows 设置中卸载会保留本机用户数据。旧便携版的草稿与设置仍在原目录，请先在旧版保存未完成的文稿。

```powershell
Get-FileHash .\TeXline-2.0.1-Setup-x64.exe -Algorithm SHA256
```

## 从源码构建 Windows 版

前端使用 TypeScript、CodeMirror 6、KaTeX 和 PDF.js，原生宿主使用 C++20、Win32 和 WebView2。在 Windows 下准备好 [NSIS 3](https://nsis.sourceforge.io/Download)、Node.js、Python 3.9 及以上版本和 WSL 的 `Ubuntu-24.04` 发行版。构建脚本从 `/usr/lib/mxe/usr/bin` 调用 MXE 的 `x86_64-w64-mingw32.static` 工具链。

```powershell
npm ci
npm run build
python build_native.py
curl.exe -fL https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip -o release/node-win-x64.zip
python tools/package_windows.py --node-zip release/node-win-x64.zip
```

构建后可运行 `release/TeXline-v2.exe`。最后一条命令会把安装程序和校验文件写入 `release/packages/2.0.1/`。再次打包时可传入新的输出目录，保留原先的包。

[反馈问题](https://github.com/novak382/TeXline/issues) · [构建和验证记录](docs/BASELINE.md)

## 使用许可

个人可为非商业研究、学习和评估查阅、构建、运行并在本地修改 TeXline。未经另行许可，不得再分发、上架应用商店或商用。用户的论文和研究成果不受此许可约束。详见 [LICENSE](LICENSE)，第三方组件保留各自的许可。
