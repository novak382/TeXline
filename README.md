# TeXline

[![AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-2563eb)](LICENSE) · [Build from source](#build-from-source) · [Contribute](CONTRIBUTING.md)

[Windows · 3.78 MB](https://github.com/novak382/TeXline/releases/download/windows-v2.3.1-setup/TeXline-2.3.1-Setup-x64.exe) · [Mac · Universal preview · 4.65 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/TeXline-2.3.1-macOS-12-Preview.dmg) · [iPad & iPhone · Xcode · 3.95 MB](https://github.com/novak382/TeXline/releases/download/ios-v2.3.1-build.11/TeXline-Remote-2.3.1-iOS-11-Source.zip) · [Website](https://texline.dev/?lang=en) · [Changelog](CHANGELOG.md) · [Discussions](https://github.com/novak382/TeXline/discussions) · [简体中文](README.zh-CN.md)

TeXline is an open-source, local-first LaTeX editor for Windows and macOS (preview), paired with an iPad and iPhone companion. Write in plain local `.tex` files, review AI suggestions inline in the source, and keep the typeset PDF beside it.

**2.3.1** · [Release source](https://github.com/novak382/TeXline/tree/7ef7db363a022fdf216376bf7f73225a63f52a98) · [Release & SHA-256](https://texline.dev/release?lang=en)

The Windows installer is unsigned. The universal Mac preview is ad hoc signed and has not been notarized. The iPad and iPhone download contains Xcode source.

[Paper Map](docs/PAPER_MAP.md) follows references from sections to equation rows, figures and citations. Open it beside the source and PDF. For a supported table, edit a cell without rebuilding the float. [Editing limits](docs/SCIENTIFIC_RELIABILITY.md) · [MCP](docs/MCP_PAPER_MAP.md)

![Paper Map](website/assets/map/line-relations.png)

[![Try reviewing an AI edit in TeXline](docs/media/texline-review-en.png)](https://texline.dev/?lang=en)

## Windows source preview

The [Windows 2.3.6 source](docs/WINDOWS_RELEASE.md) includes Live Writing and a [PDF Reader](docs/READER.md). [Try both locally in your browser](https://texline.dev/?lang=en#collaboration). The demo uses a fixed example and does not contact a model. The installer above is the stable 2.3.1 build.

Press Alt+K for Live Writing. Codex streams a draft at the cursor. A completed draft normally lands as one undoable edit. A changed label, a missing citation or unmatched braces can trigger review. This check covers common syntax inside the selection only. To review individual changes first, turn on **Review first** under **…**. Only attach a selection you are allowed to share. **Quick draft** requests low reasoning effort for this writing session using your configured model. It is off by default. Codex requests use your account allowance. You can paste an existing revision for local comparison without launching Codex.

## Review a revision

Suppose you ask an assistant to shorten a proof. It trims a sentence you were happy to lose, but also changes “for sufficiently large `n`” to “for all `n`.” Those are two very different edits.

TeXline shows proposed changes alongside the original text. Accept the shorter sentence, reject the stronger claim, then check the result in the PDF. If another tool edits the file on disk while you have unsaved work, you can compare the two versions and merge individual changes.

The assistant is optional. Connect Codex CLI, Claude Code, Gemini CLI, Ollama, or an OpenAI-compatible endpoint on Windows and the Mac direct preview, or expose TeXline itself to local agents via `TeXline --mcp` (10 tools with live dual-window optical takeover and instant `Esc` human yield) and `TeXline ctl` (one-click setup in **Settings → AI Linkage** for Antigravity, Codex, Claude Code, Claude Desktop, and Cursor, disabled by default). For local inference, choose a local model in Ollama. If you use a hosted model, the selected provider processes the text you send.

## From the PDF back to the source

Compile twice and focus the PDF, then press **Shift+B** to overlay the two builds — red marks the previous version and blue marks the new one. Switch to **Split** to compare pagination and layout on either side of a curtain.

Double-click text in the PDF to jump back to the matching source line via SyncTeX, or use **Alt+Click** / **Ctrl+Alt+J** in the source to jump forward. To cite a labeled equation, leave the cursor in your source and **Ctrl+Shift-click** the equation in the PDF to insert `\eqref{...}` (or press **Ctrl+Alt+R** to arm Point to Cite).

## Writing and typesetting

- Hover over `\eqref` to check the equation without leaving the proof.
- Keep source and PDF in separate windows across two monitors, or side by side in one window. Press `F11` (or `⇧⌘F` on Mac) for Focus mode.
- Paste a spreadsheet into a LaTeX table, arrange multi-figure layouts, or reorder Beamer slides.
- Compare a draft against an earlier file or Git revision using `latexdiff`.

<details>
<summary>See the source and PDF side by side</summary>

![TeXline showing the LaTeX source and compiled PDF of a paper](docs/media/theme_light-classic_en.webp)

</details>

## Write and annotate on iPad & iPhone

Pair your computer with [TeXline Remote (build 11)](https://github.com/novak382/TeXline/releases/tag/ios-v2.3.1-build.11) over a trusted local Wi-Fi network. On iPad, edit the `.tex` source and compile on your computer, or mark up the PDF with Apple Pencil and send back a separate `*-review-*.pdf` copy. On iPhone, read and annotate local or paired PDFs.

<img src="docs/media/remote/ipad-pencil.png" width="43%" alt="Marking up a formula on iPad" />

Quick Connect uses Winsock2 on Windows and Swift Network.framework on Mac. Open a saved document, press **Ctrl+Alt+I** on Windows or **⌘⌥I** on Mac, choose **Pair & Remember**, and scan the QR code.

Use a dedicated project folder on a trusted LAN. The default connection is unencrypted, and pairing credentials allow reading, writing and compiling files in the shared folder. Keep QR codes and pairing links private.

[iOS Remote release & SHA-256](https://github.com/novak382/TeXline/releases/tag/ios-v2.3.1-build.11) · [Pairing guide (Chinese)](docs/IPAD_REMOTE.md)

## Download & verify

### Windows (10 / 11 x64)

1. Requires Microsoft Edge WebView2 Runtime, plus [TeX Live](https://tug.org/texlive/) or [MiKTeX](https://miktex.org/) for local compilation.
2. Download [TeXline-2.3.1-Setup-x64.exe](https://github.com/novak382/TeXline/releases/download/windows-v2.3.1-setup/TeXline-2.3.1-Setup-x64.exe) (`3.78 MB`) and verify its hash against [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/windows-v2.3.1-setup/SHA256SUMS).
3. Run the per-user installer (no administrator privileges needed) and launch TeXline from the Start menu. Includes MCP v2 live optical takeover (`TeXline --mcp` / `TeXline ctl`), precision cross-window SyncTeX optics, glass formula preview, native Winsock2 Quick Connect, vector walkthroughs, and full offline PDF.js fonts.

```powershell
Get-FileHash .\TeXline-2.3.1-Setup-x64.exe -Algorithm SHA256
```

[Windows 2.3.1 · SHA-256](https://texline.dev/release#downloads) · [Mac 2.3.1 · SHA-256](https://texline.dev/release#mac)

### macOS (14+ · Apple silicon & Intel)

1. Requires [MacTeX](https://tug.org/mactex/) for local typesetting.
2. Download the universal installer for Apple silicon and Intel. [DMG](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/TeXline-2.3.1-macOS-12-Preview.dmg) · [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/macos-v2.3.1-build.12/SHA256SUMS)
3. Drag TeXline to **Applications**. Includes Quick Connect (`Swift Network.framework`), six bilingual SVG guides (`⌘K`), local CLI assistants, custom commands and SSH compilation.

> Verify the checksums before installation. Gatekeeper may block the Mac preview.

[Mac preview release notes](https://github.com/novak382/TeXline/releases/tag/macos-v2.3.1-build.12)

## Recovery and support

- **Draft recovery**: After an unexpected exit, reopen TeXline and choose **Open copies** to inspect local checkpoints before saving.
- **Links**: [Changelog](CHANGELOG.md) · [Support & privacy](docs/SUPPORT.md) · [Report a bug](https://github.com/novak382/TeXline/issues) · [Discussions](https://github.com/novak382/TeXline/discussions) · [Release checksums](https://texline.dev/release.html)

## Build from source

This repository contains the Windows host, shared editor, macOS and iOS clients, local companion, MCP integration, tests and website. From the repository root, use Node.js 22 or 24, npm and Python 3.10+.

```sh
npm ci
npm run build
```

For Windows, set up the [C++20 toolchain](CONTRIBUTING.md#windows), then restore the pinned WebView2 SDK and build the desktop app.

```sh
python tools/fetch_webview2.py
python build_native.py
```

Output goes to `release/`. See the [Apple build guide](apple/README.md), [contribution guide](CONTRIBUTING.md) and [third-party notices](ACKNOWLEDGEMENTS.md).

## License

Copyright © 2026 Jieyang Hu and the respective copyright holders. Except where separately identified, the original TeXline code and documentation in this repository are free software under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`), without warranty.

The [name and logo](TRADEMARK.md) are handled separately. Third-party components retain their own licenses. Authors retain the rights to their manuscripts and research. Earlier installers and archives retain their bundled terms, including the [legacy license](docs/licenses/Legacy-Personal-Research.txt).
