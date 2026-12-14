# TeXline

[Download for Windows · 48.62 MB](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/TeXline-2.0.1-Setup-x64.exe) · [Download for macOS · 104.00 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.10/TeXline-2.0.1-macOS-10-Preview.dmg) · [iOS source · 33.66 MB](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9) · [Website](https://texline.dev/?lang=en) · [Release notes](https://github.com/novak382/TeXline/releases/tag/windows-v2.0.1-setup) · [简体中文](README.zh-CN.md)

TeXline is a LaTeX editor for Windows and macOS (preview). Write in a local `.tex` file, review AI suggestions in the source, and keep the typeset PDF beside it.

[![Try reviewing an AI edit in TeXline](website/assets/texline-review.png)](https://texline.dev/?lang=en)

## Review a revision

Suppose you ask an assistant to shorten a proof. It trims a sentence you were happy to lose, but also changes “for sufficiently large `n`” to “for all `n`.” Those are two very different edits.

TeXline shows proposed changes alongside the original text. Accept the shorter sentence, reject the stronger claim, then check the result in the PDF. If another tool edits the file on disk while you have unsaved work, you can compare the two versions and merge individual changes.

The assistant is optional. Connect Codex CLI, Claude Code, Gemini CLI, Ollama, or an OpenAI-compatible endpoint on Windows and the Mac direct preview. For local inference, choose a local model in Ollama. If you use a hosted model, the selected provider processes the text you send.

## From the PDF back to the source

In the Windows edition, compile twice and focus the PDF. Press **Shift+B** to overlay the two builds. Red marks the previous version and blue marks the new one. Switch to Split to compare the layout on either side of a divider.

Double-click text in the PDF to return to the corresponding source through SyncTeX. To cite a labeled equation, leave the insertion point in the source and **Ctrl+Shift-click** the equation. TeXline inserts a reference such as `\eqref{eq:orbit}`. **Ctrl+Alt+R** also arms Point to Cite.

## Writing and typesetting

- Hover over `\eqref` to check the equation without leaving the proof.
- Put the PDF on a second monitor, or keep it next to the source in one window. Press `F11` to hide the controls.
- Paste a spreadsheet into a LaTeX table, arrange figures, or reorder Beamer slides.
- Before submission, compare the draft with an earlier file or Git revision using `latexdiff`.

<details>
<summary>See the source and PDF side by side</summary>

![TeXline showing the LaTeX source and compiled PDF of a paper](website/assets/media/theme_light-classic_en.webp)

</details>

## Recover a draft

If TeXline closes unexpectedly, start it again from the same folder and choose **Open copies**. Each draft opens in a separate unsaved tab. Check it against the original before saving.

TeXline queues a local checkpoint after 750 ms of inactivity or about every three seconds during continuous typing. The last edits may be missing. Draft text is stored without separate encryption in the Windows profile (`%LOCALAPPDATA%\TeXline\User Data`). Keep that folder private.

## Pair TeXline Remote on iOS

[Build TeXline Remote 9 in Xcode](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9) for iPadOS and iOS 17 or later. On iPad, edit the source and compile on your computer, or use Apple Pencil to mark up the PDF and send back a separate copy. On iPhone, read and annotate local or paired PDFs.

<img src="docs/media/remote/ipad-pencil.png" width="43%" alt="Marking up a formula on iPad" />

Both the Windows installer and [Mac preview build 10](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.10) bundle the Quick Connect runtime — no separate Node.js installation is needed. Open a saved document and press **Ctrl+Alt+I** on Windows or **⌘⌥I** on Mac. Choose **Pair & Remember** and scan the code with your iPad or iPhone.

Use a dedicated project folder on a trusted LAN. The default connection is unencrypted. Pairing credentials allow reading, writing and compiling files in the shared folder. Keep the QR code and pairing link private.

[iOS source release and SHA-256](https://github.com/novak382/TeXline/releases/tag/ios-v2.0.1-build.9) · [Setup and screenshots](apple/README.md#mobile) · [Pairing guide in Chinese](docs/IPAD_REMOTE.md)

## macOS preview

Build 10 ships as a drag-to-Applications DMG with the Quick Connect runtime (`Node.js 24.24.0`), six bilingual [Mac walkthroughs](apple/macOS/Onboarding) (press **⌘K** and search for **Get Started**), local CLI assistants, custom commands and SSH compilation.

[DMG preview · 104.00 MB](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.10/TeXline-2.0.1-macOS-10-Preview.dmg) · [Release notes and SHA-256](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.10) · [Build direct DMG](apple/DIRECT.md) · [Sandboxed build notes](apple/README.md)

Requires macOS 14 or later on Apple silicon or Intel. Install [MacTeX](https://tug.org/mactex/) for local typesetting. The preview is ad hoc signed and has not been notarized by Apple; if macOS blocks first launch, open **System Settings → Privacy & Security → Open Anyway**, or build from source.

## Run TeXline on Windows

1. Use Windows 10 or 11 x64 with the Microsoft Edge WebView2 Runtime. To compile a document, install [TeX Live](https://tug.org/texlive/) or [MiKTeX](https://miktex.org/).
2. Download the [Windows installer](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/TeXline-2.0.1-Setup-x64.exe) (48.62 MB). The installer is unsigned. Compare its hash with [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/windows-v2.0.1-setup/SHA256SUMS) using the command below.
3. Close TeXline, run the EXE and launch TeXline from the Start menu. Quick Connect and 12 offline demos are included. No administrator privileges are required.

Run the installer again to update. Uninstalling through Windows Settings keeps your user profile. Earlier portable copies keep their own drafts and preferences. Save any unfinished work in the old copy first.

```powershell
Get-FileHash .\TeXline-2.0.1-Setup-x64.exe -Algorithm SHA256
```

## Build for Windows from source

The frontend uses TypeScript, CodeMirror 6, KaTeX and PDF.js. The C++20 host uses Win32 and WebView2. On Windows, install [NSIS 3](https://nsis.sourceforge.io/Download), Node.js, Python 3.9+ and WSL with an `Ubuntu-24.04` distribution. The build script expects MXE's `x86_64-w64-mingw32.static` toolchain under `/usr/lib/mxe/usr/bin`.

```powershell
npm ci
npm run build
python build_native.py
curl.exe -fL https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip -o release/node-win-x64.zip
python tools/package_windows.py --node-zip release/node-win-x64.zip
```

Run `release/TeXline-v2.exe` to test the build. The last command writes the installer and its SHA-256 checksum to `release/packages/2.0.1/`. To keep earlier packages, pass a fresh output directory as an argument.

[Report a bug](https://github.com/novak382/TeXline/issues) · [Build and verification notes](docs/BASELINE.md)

## License

Individuals may inspect, build, run and modify TeXline locally for personal, non-commercial research, study and evaluation. Redistribution, app store submission and commercial use require separate permission. Your manuscripts and research results remain yours. See [LICENSE](LICENSE) for the terms and exceptions. Third-party components retain their own licenses.
