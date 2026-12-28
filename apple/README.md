# TeXline 2.3.1 · Mac 12 · iPhone and iPad 11

[Apple preview workflow](../.github/workflows/apple.yml) · [Builds and checks](https://github.com/novak382/TeXline/actions/workflows/apple.yml)

The download links for 2.2.0 refer to the previous builds. The 2.3.1 workflow produces a universal, ad hoc signed Mac preview and a mobile source ZIP. The Mac preview has no Developer ID or notarization. Keep Gatekeeper enabled. Installation on an iPhone or iPad requires a development team in Xcode.

Download both build artifacts from one workflow run and unpack them into separate subfolders under one directory. Run `python3 apple/tools/verify_preview.py /path/to/directory` with Python 3.11 or later in the matching checkout. The check compares the SHA-256 manifests, versions and every shared editor asset.

## What's in this source preview

### Mac workspace

Use File → Open Recent to return to a document. ⌘Y previews the saved source or PDF through Quick Look. It does not write an unsaved buffer. With independent windows open, ⌥⌘1, ⌥⌘2 and ⌥⌘3 focus Source, PDF and Paper Map. Use ⇧⌥⌘T to gather and tile the open panes on one display, then ⇧⌥⌘R to restore their previous positions. Leave full screen before tiling.

See [Paper Map, reference previews and Pencil](PAPER_SURFACE.md) for pinch, hover and page review gestures.

### Platforms

- **Mac** · Press ⌥⌘G to open Paper Map. Detach it to keep the editor, PDF and map visible together. Use the tile action on a sufficiently wide screen. Close the map with ⌘W. It reads the editor's current graph. Edits remain in the source window.
- **Mac Direct** · Select PDF in the version timeline to typeset a past source revision with pdfLaTeX or XeLaTeX. The build reads **current** dependencies. It cannot reproduce a past project in which figures, fonts, chapters or bibliography files have changed. Closing the comparison releases its temporary output.
- **iPad** · Use ⌥⌘G in the connected workspace or choose Paper Map from the View menu. Source and PDF modes share one inline map. In the offline reader, tap the page number to search PDF headings or jump to a page. The reading history returns to a page without moving ink between pages.
- **iPhone** · Open the contents from the page counter. Search headings or enter a physical page number. Use the More menu to revisit a jump from the contents, a search, a bookmark or a note. The trail stays in memory for this revision only, up to 64 positions.
- The mobile reader uses the PDF outline. The source graph requires a connected iPad or desktop. The iPhone does not run a TeX engine.

## 使用 2.3.1 源码预览

Mac 和联动中的 iPad 可按 ⌥⌘G 打开 Paper Map。Mac 可以分离地图，并排查看源码、PDF 和地图。直装版的时间轴可按需排版历史源码，图表、子文件和文献仍取自当前项目。

iPhone 和 iPad 在离线阅读时点页码可查目录，也能输入页码直达。通过更多菜单返回上个位置，最多保留 64 步。目录取自 PDF，离线时不推断源码关系。

GitHub Actions 提供测试构建。Mac 包使用临时签名，未经 Apple 公证。移动端提供可由 Xcode 构建的源码，安装到真机需要开发签名。

[Direct DMG preview and build instructions](DIRECT.md)

Write LaTeX in one window and review the PDF in another. The Mac host uses Swift 6, AppKit and WebKit. The PDF viewer and CodeMirror editor run locally. The preview requires macOS 14 or newer on Apple silicon or Intel.

<p><img src="../docs/media/remote/mac-map.png" width="40%" alt="Paper Map in a separate Mac window" /> <img src="../docs/media/remote/ipad-map.png" width="32%" alt="Paper Map on a connected iPad" /></p>

## Mac guide

Press ⌘K and search for **Get Started** or **入门指南**. Six bilingual walkthroughs show the editor and PDF side by side, AI review, external changes, table editing, Beamer and focus mode. Press ⇧⌘F to switch focus mode on macOS.

Each topic renders an offline SVG scene in English or Chinese. Switch languages while a scene is open. Both targets package the same `apple/Resources/dist`, including PDF.js CMaps and standard fonts.

After a web build, run `python3 apple/tools/sync_dist_to_apple.py` and regenerate the Xcode project. Run `python3 apple/tools/test_mac.py sandbox` to check the SVGs, language changes and review persistence.

## Appearance

Choose System, Light or Dark on each device. The editor, PDF and map windows share one Mac preference. On iPad the library, pairing guide and connected workspace share the iPad preference. Set paper color independently. Night mode affects PDF display only.

## Try the local sandbox build

1. Build the sandbox app below and verify the signature. This local build is ad hoc signed and has no Apple notarization.
2. Install [MacTeX](https://tug.org/mactex/) to compile documents. Start with a separate copy of [sample](sample), a synthetic project with a bibliography and an included file.
3. Open `main.tex`. In the File menu, choose **授权项目文件夹…** and select only the project folder. Press ⌘Return. Use trusted TeX projects and keep a backup before trying a preview.

The sandboxed Release configuration disables CLI assistants, custom shell commands and remote compilation. Hosted AI services receive the text you choose to send. Credentials for supported API providers are stored in Keychain. Keep documents, tokens and personal paths out of public bug reports.

## Build the sandbox version from the repository root

Use a clean checkout of the workflow commit with full Xcode 26, Python 3.11+, XcodeGen, Node.js 24 and npm. Use a different output directory for each build.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
python3 apple/tools/verify_rpc_parity.py
python3 apple/build.py --test --output release/macOS
codesign --verify --strict release/macOS/TeXline.app
lipo -archs release/macOS/TeXline.app/Contents/MacOS/TeXline
```

Omit `--test` for a build without the MacTeX integration tests. Tests use loopback services, disposable projects and a hidden WebKit window. The build stages the shared [web sources](../src) and the desktop [Companion](macOS/NativeCompanionServer.swift) in a temporary directory, then runs TypeScript, Vite, XcodeGen and Xcode. Only the resulting app goes into the output folder. Windows sources and build outputs stay in place.

- [macOS](macOS) contains the window controller, project permissions, file watches, safe saves, TeX and SyncTeX services, network client and Keychain integration.
- [Shared](Shared) contains the WebKit bridge, RPC types, menus, privacy information and [third-party notices](Shared/ThirdPartyNotices.txt).
- [tools](tools) includes the Mac service, sandbox, API and bridge tests. The RPC check compares both native dispatch tables. Only local editors can start or stop the Companion.

## Mac 入门指南

按 ⌘K 搜索「入门指南」，可观看六组中英文 SVG 动画。AI 回复为预设示例，修订的保存、审阅与接受均在示例文稿上实际执行。沙盒版请先在「文件」菜单授权项目文件夹。按 ⇧⌘F 切换专注模式。

## 界面与 PDF 颜色

界面默认跟随系统。Mac 在「显示 → 界面外观」中选择跟随系统、浅色或深色。升级时保留已启用的自选配色。iPad 在文稿首页点半明半暗的圆形图标，或从联动工作区菜单切换。两台设备分别记住自己的选择。

PDF 默认显示原色。Mac 在「设置 → PDF」中选择纸色。iPad 本机阅读和批注时，点「… → PDF 显示」。iPad 联动和本机阅读共用纸色偏好。夜间反色只改变屏幕显示，原文件及分享、回传的批注副本不受影响。

## 本地构建

支持 macOS 14 及以上系统，兼容 Apple 芯片和 Intel。预览版使用临时签名，尚未取得 Developer ID 分发签名和 Apple 公证，系统可能阻止打开。可在版本对应的源码根目录按上面的命令自行构建。需要完整 Xcode、XcodeGen、Python 3.9 以上和 Node.js 24。跳过集成测试时可移除 `--test`。

安装 MacTeX 后，先复制一份 [sample](sample) 文件夹，打开其中的 main.tex。在「文件 → 授权项目文件夹」选择该副本，按 ⌘Return 编译。沙盒版禁用命令行助手、自定义命令和远程编译。[直发预览版 11](DIRECT.md) 支持这些功能，无需应用内项目授权，系统权限仍然有效。使用第三方模型时，所选文本会发给对应服务。请勿在公开反馈中附上论文、密钥和个人路径。


<a id="mobile"></a>

## iPhone 与 iPad

**TeXline Remote 2.3.1 (11)** · [Swift source](iPadOS) · [Pairing instructions](../docs/IPAD_REMOTE.md) · [Privacy and support](SUPPORT.md)

The iPhone and iPad share one target. Open a PDF offline or connect to a computer. On iPhone, use the page control for bookmarks, the outline and notes. Select text before highlighting it. On iPad, use Pencil to mark up the page or choose which device shows the source. The [2.3.1 captures](https://github.com/novak382/TeXline/actions/runs/52102311936) use synthetic example documents in a Mac WebKit window and the iPhone 17 Pro Max and iPad Pro 13-inch simulators on 26.2.

<p><img src="../docs/media/remote/iphone-home.png" width="23%" alt="Open a PDF or connect" /> <img src="../docs/media/remote/iphone-pair.png" width="28%" alt="Pairing instructions" /> <img src="../docs/media/remote/iphone-reader.png" width="28%" alt="Highlight and note on iPhone" /></p>
<p><img src="../docs/media/remote/ipad-source.png" width="31%" alt="Editing on iPad" /> <img src="../docs/media/remote/ipad-reading.png" width="31%" alt="Dark controls with white paper on iPad" /> <img src="../docs/media/remote/ipad-pencil.png" width="31%" alt="Annotating the revised PDF with PencilKit" /></p>

构建 11 使用同一个 App、应用标识和 Xcode 方案。iPhone 使用原生 PDFKit，iPad 保留完整工作区和手写功能，分屏不会切换设备模式。两端均可在「… → PDF 显示」中独立设置纸色。

- iPhone 首页点「打开 PDF」，也可从「文件」打开 PDF。导入后保留本机副本，左滑可移除。
- 长按选中文字，再点荧光笔高亮。点气泡为选文或当前页写备注。点左下角页码进入目录、书签和批注，点铅笔可编辑备注，左滑可删除。没有内嵌目录的 PDF 显示页码列表。搜索和选文高亮需要 PDF 自带文字层。
- 在 Mac 或 Windows 打开主文稿，使用「iOS 联动」中的二维码。手机扫码核对地址后点「查看最新 PDF」。主文稿同名的 PDF 更新时可手动打开新版。不同版本分别保存，旧稿和批注仍在本机。
- 手机不请求切换电脑窗口，不编辑源码或发起编译。手机不会自动回传批注，可在「…」里共享带标准 PDF 批注的副本。配对使用现有桌面共享权限，请仅在可信局域网使用。
- 在独立模拟器运行 `python3 apple/tools/test_phone.py --screenshots /tmp/texline-phone` 验证阅读、批注、离线恢复与局域网协议。相机扫码需另用真机验证。

TeXline Remote runs on iOS and iPadOS 17 or later. The mobile release ZIP includes the web assets. From the extracted apple folder, run `xcodegen generate && open TeXlineApple.xcodeproj`. The Mac ZIP contains the desktop app only. To install the mobile app, use a clean checkout and run these commands at the repository root.

```sh
npm ci
npm run build
python3 apple/tools/sync_dist_to_apple.py
(cd apple && xcodegen generate)
open apple/TeXlineApple.xcodeproj
```

Select the TeXlineiPad scheme, your iPhone or iPad and a development team in Signing & Capabilities. Use your own unique bundle identifier if needed. Run in Xcode. Generated projects and signing data stay local. To test with a temporary simulator, run `python3 apple/tools/test_ipad.py` with the iPadOS 18.1 runtime and MacTeX installed.

Both Mac configurations use the native sharing service. Open a saved document and press ⌘⌥I. Choose Pair & Remember, scan on iPhone or iPad and verify the address. Sharing permits read/write access and TeX compilation in the document folder. Use trusted projects on a trusted LAN. Closing the editor or choosing Stop Sharing closes the listener.

在 Xcode 中选择 TeXlineiPad、自己的开发团队和设备，运行即可。iPad 支持本机 PDF 阅读和手写批注。Mac 直发版和沙盒版均内置原生共享服务，打开文稿后按 ⌘⌥I 启动共享。详见[三端联动说明](../docs/IPAD_REMOTE.md)。

## Check the builds

After building and syncing the web assets, run these commands from the repository root on a Mac. The archive command needs a new output path. It verifies the two device families, architectures and bundled assets. It does not upload anything. Keep signing profiles and archives private.

```sh
python3 apple/tools/check_apple.py
python3 apple/tools/archive_store.py release/Apple-archives
```

Install MacTeX and an iOS simulator runtime (17 or later). The runner selects installed devices and runs the two suites in sequence. It uses disposable simulators, synthetic documents and a local Companion.

```sh
python3 apple/tools/simulators.py /tmp/texline-simulator-shots
```
