# TeXline for macOS and iPadOS · 2.0.1 (6)

[Download the earlier macOS preview (4)](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.4/TeXline-2.0.1-4-macOS-Universal.zip) · [Release and checksums](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.4) · [简体中文](#本地构建)

Write LaTeX in one window and review the PDF in another. The Mac host uses Swift 6, AppKit and WebKit. The PDF viewer and CodeMirror editor run locally. The preview requires macOS 14 or newer on Apple silicon or Intel.

## Appearance in build 6

Choose System, Light or Dark on each device. The two Mac windows share one preference. On iPad the library, pairing guide and connected workspace share the iPad preference. Set paper color independently. Night mode affects PDF display only. The download above is an earlier build.

## Try the preview

1. Download the ZIP and SHA256SUMS into the same folder. Run `shasum -a 256 -c SHA256SUMS` there. The app has an ad hoc signature, with no Developer ID or Apple notarization. macOS may prevent it from launching. You can build from the corresponding source tag below.
2. Install [MacTeX](https://tug.org/mactex/) to compile documents. Start with a separate copy of [sample](sample), a synthetic project with a bibliography and an included file.
3. Open `main.tex`. In the File menu, choose **授权项目文件夹…** and select only the project folder. Press ⌘Return. Use trusted TeX projects and keep a backup before trying a preview.

The sandboxed Release configuration disables CLI assistants, custom shell commands and remote compilation. Hosted AI services receive the text you choose to send. Credentials for supported API providers are stored in Keychain. Keep documents, tokens and personal paths out of public bug reports.

## Build from the repository root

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

## 界面与 PDF 颜色

构建 6 默认跟随系统。Mac 在「显示 → 界面外观」中选择跟随系统、浅色或深色。升级时保留已启用的自选配色。iPad 在文稿首页点半明半暗的圆形图标，或从联动工作区菜单切换。两台设备分别记住自己的选择。

PDF 默认显示原色。Mac 在「设置 → PDF」中选择纸色。iPad 本机阅读和批注时，点「… → PDF 显示」。iPad 联动和本机阅读共用纸色偏好。夜间反色只改变屏幕显示，原文件及分享、回传的批注副本不受影响。

## 本地构建

支持 macOS 14 及以上系统，兼容 Apple 芯片和 Intel。预览版使用临时签名，尚未取得 Developer ID 分发签名和 Apple 公证，系统可能阻止打开。可在版本对应的源码根目录按上面的命令自行构建。需要完整 Xcode、XcodeGen、Python 3.9 以上和 Node.js 24。跳过集成测试时可移除 `--test`。

安装 MacTeX 后，先复制一份 [sample](sample) 文件夹，打开其中的 main.tex。在「文件 → 授权项目文件夹」选择该副本，按 ⌘Return 编译。预览版禁用命令行助手、自定义命令和远程编译。使用第三方模型时，所选文本会发给对应服务。请勿在公开反馈中附上论文、密钥和个人路径。


## iPadOS

TeXline Remote runs on iPadOS 17 or later. The Mac ZIP contains the desktop app only. To install the iPad app, use a clean checkout and run these commands at the repository root.

```sh
npm ci
npm run build
python3 apple/tools/sync_dist_to_apple.py
(cd apple && xcodegen generate)
open apple/TeXlineApple.xcodeproj
```

Select the TeXlineiPad scheme, your iPad and a development team in Signing & Capabilities. Use your own unique bundle identifier if needed. Run in Xcode. Generated projects and signing data stay local. To test with a temporary simulator, run `python3 apple/tools/test_ipad.py` with the iPadOS 18.1 runtime and MacTeX installed.

On the Mac, install Node.js 24 or newer at `/opt/homebrew/bin/node` or `/usr/local/bin/node`. The macOS sandbox uses read-only exceptions for MacTeX, Node and Homebrew libraries. Open a saved document and press ⌘⌥I. Choose Pair & Remember, scan on iPad and verify the address. Sharing permits read/write access and TeX compilation in the document folder. Use trusted projects on a trusted LAN. Closing the editor or choosing Stop Sharing closes the listener.

在 Xcode 中选择 TeXlineiPad、自己的开发团队和设备，运行即可。iPad 支持本机 PDF 阅读和手写批注。电脑端先安装 Node.js 24 或更新版本，打开文稿后按 ⌘⌥I 启动共享。详见[三端联动说明](../docs/IPAD_REMOTE.md)。
