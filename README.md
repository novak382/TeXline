# TeXline

[Download for Windows · 7.76 MB](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64.zip) · [Download for macOS (preview)](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [iPhone & iPad source](apple/README.md#mobile) · [Try the demo](https://texline.dev/?lang=en) · [Release notes](https://github.com/novak382/TeXline/releases/tag/v2.0.1) · [简体中文](README.zh-CN.md)

TeXline is a LaTeX editor for Windows and macOS (preview). Write in a local `.tex` file, review AI suggestions in the source, and keep the typeset PDF beside it.

[![Try reviewing an AI edit in TeXline](website/assets/texline-review.png)](https://texline.dev/?lang=en)

## Review a revision

Suppose you ask an assistant to shorten a proof. It trims a sentence you were happy to lose, but also changes “for sufficiently large `n`” to “for all `n`.” Those are two very different edits.

TeXline shows proposed changes alongside the original text. Accept the shorter sentence, reject the stronger claim, then check the result in the PDF. If another tool edits the file on disk while you have unsaved work, you can compare the two versions and merge individual changes.

The assistant is optional. Connect Codex CLI, Claude Code, Gemini CLI, Ollama, or an OpenAI-compatible endpoint. For local inference, choose a local model in Ollama. If you use a hosted model, the selected provider processes the text you send.

[Watch a revision in the editor](https://texline.dev/assets/media/demo_ai_en.mp4)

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

TeXline queues a local checkpoint after 750 ms of inactivity or about every three seconds during continuous typing. The last edits may be missing. Draft text is stored without separate encryption in the WebView2 profile beside the app (`.webview2-data`). Keep that folder private.

## Read and annotate on iPad or iPhone

**TeXline Remote 2.0.1 (8)** is a single iOS and iPadOS app. Import a PDF and annotate it offline on either device. [Build it with Xcode](apple/README.md#mobile). There is no public App Store or TestFlight download yet.

- **iPad** can show your compiled PDF, send back a separate copy with Pencil annotations, or let you edit LaTeX with a keyboard while the computer displays the PDF.
- **iPhone** can fetch the latest PDF, search, navigate the outline, bookmark pages, highlight text and share a copy with notes. Earlier annotations stay with their original revision.

<p><img src="docs/media/remote/ipad-pencil.png" width="43%" alt="Marking up a formula on iPad" /> &nbsp; <img src="docs/media/remote/iphone-search.png" width="32%" alt="Searching a paper on iPhone" /></p>

Install Node.js 24+ on the computer. Open a saved main file or PDF, press **⌘⌥I** on Mac or **Ctrl+Alt+I** on Windows and choose **Pair & Remember**. The desktop menu is called **iPad 联动** for both devices. **The Windows 2.0.1 ZIP predates Quick Connect.** Build the current source to use it on Windows.

Use a dedicated project folder on a trusted LAN. The default connection is unencrypted. Pairing credentials allow reading, writing and compiling files in the shared folder. Keep the QR code and pairing link private.

[Setup and screenshots](apple/README.md#mobile) · [Pairing guide in Chinese](docs/IPAD_REMOTE.md)

## macOS preview

Build 9 includes six [Mac walkthroughs](apple/macOS/Onboarding) in English and Chinese. Press ⌘K and search for **Get Started**. This build also fixes saving suggested edits for review.

[Universal ZIP](https://github.com/novak382/TeXline/releases/download/macos-v2.0.1-build.9/TeXline-2.0.1-9-macOS-Universal.zip) · [Release notes and SHA-256](https://github.com/novak382/TeXline/releases/tag/macos-v2.0.1-build.9) · [Build for macOS](apple/README.md)

Requires macOS 14 or later on Apple silicon or Intel. The app is ad hoc signed and has not been notarized by Apple. macOS may block it on first launch. Install [MacTeX](https://tug.org/mactex/) to typeset, grant access to your project folder in the File menu, then press ⌘Return. The sandboxed build excludes CLI assistants, custom commands and remote compilation.

## Run TeXline on Windows

1. Use Windows 10 or 11 x64 with the Microsoft Edge WebView2 Runtime. To compile a document, install [TeX Live](https://tug.org/texlive/) or [MiKTeX](https://miktex.org/).
2. Download the [standard ZIP](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64.zip) or the [full ZIP](https://github.com/novak382/TeXline/releases/download/v2.0.1/TeXline-2.0.1-Portable-x64-Full.zip). Both include the same editor and illustrated guide. The full ZIP adds 12 offline videos and weighs 26.38 MB.
3. Extract the entire ZIP to a new folder and open `TeXline.exe`. Keep `dist/` and `WebView2Loader.dll` next to it.

The Windows build is unsigned. Compare the ZIP hash with [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/v2.0.1/SHA256SUMS) before running it.

```powershell
Get-FileHash .\TeXline-2.0.1-Portable-x64.zip -Algorithm SHA256
```

## Build for Windows from source

The frontend uses TypeScript, CodeMirror 6, KaTeX and PDF.js. The C++20 host uses Win32 and WebView2. On Windows, install Node.js, Python 3.9+ and WSL with an `Ubuntu-24.04` distribution. The build script expects MXE's `x86_64-w64-mingw32.static` toolchain under `/usr/lib/mxe/usr/bin`.

```powershell
npm ci
npm run build
python build_native.py
python tools/package_portable.py
```

Run `release/TeXline-v2.exe` to test the build. The last command writes both ZIPs and their checksums to `release/packages/2.0.1/`. To keep earlier packages, pass a fresh output directory as an argument.

[Report a bug](https://github.com/novak382/TeXline/issues) · [Build and verification notes](docs/BASELINE.md)
