# TeXline 2.0.1 · Mac 10 · iOS 9 candidate

[Direct DMG preview and build instructions (10)](DIRECT.md) · [Previous sandbox preview (9)](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [Release and checksums](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.9) · [简体中文](#本地构建)

Write LaTeX in one window and review the PDF in another. The Mac host uses Swift 6, AppKit and WebKit. The PDF viewer and CodeMirror editor run locally. The preview requires macOS 14 or newer on Apple silicon or Intel.

## Mac guide since build 9

Press ⌘K and search for **Get Started** or **入门指南**. Six bilingual walkthroughs show the editor and PDF side by side, AI review, external changes, table editing, Beamer and focus mode. Press ⇧⌘F to switch focus mode on macOS.

The [Mac clips and posters](macOS/Onboarding) were captured from AppKit and WKWebView with scripted input in isolated windows. The sample uses original TikZ curves typeset with XeLaTeX. The AI response is a labeled fixture. The review and acceptance steps run against a real sample document. Grant access to the project folder to save review data beside the document.

After a web build, run `python3 apple/tools/sync_dist_to_apple.py` and regenerate the Xcode project. The Mac target bundles `Resources/macOS/dist`. The mobile target still uses `Resources/dist`. Run `python3 apple/tools/test_mac.py sandbox` to check playback, language changes, posters and review persistence.

## Appearance

Choose System, Light or Dark on each device. The two Mac windows share one preference. On iPad the library, pairing guide and connected workspace share the iPad preference. Set paper color independently. Night mode affects PDF display only.

## Try the sandbox preview (9)

1. Download the ZIP and SHA256SUMS into the same folder. Run `shasum -a 256 -c SHA256SUMS` there. The app has an ad hoc signature, with no Developer ID or Apple notarization. macOS may prevent it from launching. You can build from the corresponding source tag below.
2. Install [MacTeX](https://tug.org/mactex/) to compile documents. Start with a separate copy of [sample](sample), a synthetic project with a bibliography and an included file.
3. Open `main.tex`. In the File menu, choose **授权项目文件夹…** and select only the project folder. Press ⌘Return. Use trusted TeX projects and keep a backup before trying a preview.

The sandboxed Release configuration disables CLI assistants, custom shell commands and remote compilation. Hosted AI services receive the text you choose to send. Credentials for supported API providers are stored in Keychain. Keep documents, tokens and personal paths out of public bug reports.

## Build the sandbox version from the repository root

Use a clean checkout of the release tag with full Xcode, Python 3.9+, XcodeGen, Node.js 24 and npm. Tested with Xcode 27.2 and XcodeGen 2.49.1. Use a different output directory for each build.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
python3 apple/tools/verify_rpc_parity.py
python3 apple/build.py --test --output release/macOS
codesign --verify --strict release/macOS/TeXline.app
lipo -archs release/macOS/TeXline.app/Contents/MacOS/TeXline
```

Omit `--test` for a build without the MacTeX integration tests. Tests use loopback services, disposable projects and a hidden WebKit window. The build stages the shared [web sources](../src) and the desktop [Companion](companion) in a temporary directory, then runs TypeScript, Vite, XcodeGen and Xcode. Only the resulting app goes into the output folder. Windows sources and build outputs stay in place.

- [macOS](macOS) contains the window controller, project permissions, file watches, safe saves, TeX and SyncTeX services, network client and Keychain integration.
- [Shared](Shared) contains the WebKit bridge, RPC types, menus, privacy information and [third-party notices](Shared/ThirdPartyNotices.txt).
- [tools](tools) includes the Mac service, sandbox, API and bridge tests. The RPC check compares both native dispatch tables. Only local editors can start or stop the Companion.

## Mac 入门指南

按 ⌘K 搜索「入门指南」，可观看六组中英文 Mac 实录。AI 回复为预设示例，修订的保存、审阅与接受均在示例文稿上实际执行。沙盒版请先在「文件」菜单授权项目文件夹。按 ⇧⌘F 切换专注模式。

## 界面与 PDF 颜色

界面默认跟随系统。Mac 在「显示 → 界面外观」中选择跟随系统、浅色或深色。升级时保留已启用的自选配色。iPad 在文稿首页点半明半暗的圆形图标，或从联动工作区菜单切换。两台设备分别记住自己的选择。

PDF 默认显示原色。Mac 在「设置 → PDF」中选择纸色。iPad 本机阅读和批注时，点「… → PDF 显示」。iPad 联动和本机阅读共用纸色偏好。夜间反色只改变屏幕显示，原文件及分享、回传的批注副本不受影响。

## 本地构建

支持 macOS 14 及以上系统，兼容 Apple 芯片和 Intel。预览版使用临时签名，尚未取得 Developer ID 分发签名和 Apple 公证，系统可能阻止打开。可在版本对应的源码根目录按上面的命令自行构建。需要完整 Xcode、XcodeGen、Python 3.9 以上和 Node.js 24。跳过集成测试时可移除 `--test`。

安装 MacTeX 后，先复制一份 [sample](sample) 文件夹，打开其中的 main.tex。在「文件 → 授权项目文件夹」选择该副本，按 ⌘Return 编译。沙盒版禁用命令行助手、自定义命令和远程编译。[直发预览版 10](DIRECT.md) 支持这些功能，无需应用内项目授权，系统权限仍然有效。使用第三方模型时，所选文本会发给对应服务。请勿在公开反馈中附上论文、密钥和个人路径。


<a id="mobile"></a>

## iPhone 与 iPad

**TeXline Remote 2.0.1 (8)** · [Swift source](iPadOS) · [Pairing instructions](../docs/IPAD_REMOTE.md) · [Privacy and support](SUPPORT.md)

The iPhone and iPad share one target. Open a PDF offline or connect to a computer. On iPhone, use the page control for bookmarks, the outline and notes. Select text before highlighting it. On iPad, use Pencil to mark up the page or choose which device shows the source. The screenshots below use an example project in the simulator.

<p><img src="../docs/media/remote/iphone-home.png" width="23%" alt="Open a PDF or connect" /> <img src="../docs/media/remote/iphone-pair.png" width="28%" alt="Pairing instructions" /> <img src="../docs/media/remote/iphone-reader.png" width="28%" alt="Highlight and note on iPhone" /></p>
<p><img src="../docs/media/remote/ipad-source.png" width="44%" alt="Editing on iPad" /> <img src="../docs/media/remote/ipad-reading.png" width="44%" alt="Dark controls with white paper on iPad" /></p>

构建 8 使用同一个 App、应用标识和 Xcode 方案。iPhone 使用原生 PDFKit，iPad 保留完整工作区和手写功能，分屏不会切换设备模式。两端均可在「… → PDF 显示」中独立设置纸色。

- iPhone 首页点「打开 PDF」，也可从「文件」打开 PDF。导入后保留本机副本，左滑可移除。
- 长按选中文字，再点荧光笔高亮。点气泡为选文或当前页写备注。点左下角页码进入目录、书签和批注，点铅笔可编辑备注，左滑可删除。没有内嵌目录的 PDF 显示页码列表。搜索和选文高亮需要 PDF 自带文字层。
- 在 Mac 或 Windows 打开主文稿，使用「iOS 联动」（Mac 构建 9 及旧版为「iPad 联动」）中的二维码。手机扫码核对地址后点「查看最新 PDF」。主文稿同名的 PDF 更新时可手动打开新版。不同版本分别保存，旧稿和批注仍在本机。
- 手机不请求切换电脑窗口，不编辑源码或发起编译。手机不会自动回传批注，可在「…」里共享带标准 PDF 批注的副本。配对使用现有桌面共享权限，请仅在可信局域网使用。
- 在独立模拟器运行 `python3 apple/tools/test_phone.py --screenshots /tmp/texline-phone` 验证阅读、批注、离线恢复与局域网协议。相机扫码需另用真机验证。

TeXline Remote runs on iOS and iPadOS 17 or later. The Mac ZIP contains the desktop app only. To install the mobile app, use a clean checkout and run these commands at the repository root.

```sh
npm ci
npm run build
python3 apple/tools/sync_dist_to_apple.py
(cd apple && xcodegen generate)
open apple/TeXlineApple.xcodeproj
```

Select the TeXlineiPad scheme, your iPhone or iPad and a development team in Signing & Capabilities. Use your own unique bundle identifier if needed. Run in Xcode. Generated projects and signing data stay local. To test with a temporary simulator, run `python3 apple/tools/test_ipad.py` with the iPadOS 18.1 runtime and MacTeX installed.

Direct build 10 includes Node. For the Mac sandbox only, install Node.js 24 or newer at `/opt/homebrew/bin/node` or `/usr/local/bin/node`. The macOS sandbox uses read-only exceptions for MacTeX, Node and Homebrew libraries. Open a saved document and press ⌘⌥I. Choose Pair & Remember, scan on iPhone or iPad and verify the address. Sharing permits read/write access and TeX compilation in the document folder. Use trusted projects on a trusted LAN. Closing the editor or choosing Stop Sharing closes the listener.

在 Xcode 中选择 TeXlineiPad、自己的开发团队和设备，运行即可。iPad 支持本机 PDF 阅读和手写批注。Mac 直发版已内置运行时，沙盒版需先安装 Node.js 24 或更新版本，打开文稿后按 ⌘⌥I 启动共享。详见[三端联动说明](../docs/IPAD_REMOTE.md)。

## Check the builds

After building and syncing the web assets, run these commands from the repository root on a Mac. The archive command needs a new output path. It verifies the two device families, architectures and bundled assets. It does not upload anything. Keep signing profiles and archives private.

```sh
python3 apple/tools/check_apple.py
python3 apple/tools/archive_store.py release/Apple-archives
```

For the simulator checks, install MacTeX and the iOS 18.1 simulator runtime. Run one check at a time. Both use temporary devices, test documents and a local Companion.

```sh
python3 apple/tools/test_phone.py
python3 apple/tools/test_ipad.py
```
