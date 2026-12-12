# TeXline

[Download for Windows · 7.76 MB](https://github.com/novak382/TeXline/releases/download/v2.0.0/TeXline-2.0.0-Portable-x64.zip) · [Try the demo](https://texline.dev/?lang=en) · [Release notes](https://github.com/novak382/TeXline/releases/tag/v2.0.0) · [简体中文](README.zh-CN.md)

TeXline is a LaTeX editor for Windows. Write in a local `.tex` file, review AI suggestions in the source, and keep the typeset PDF beside it.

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

## Run TeXline

1. Use Windows 10 or 11 x64 with the Microsoft Edge WebView2 Runtime. To compile a document, install [TeX Live](https://tug.org/texlive/) or [MiKTeX](https://miktex.org/).
2. Download the [standard ZIP](https://github.com/novak382/TeXline/releases/download/v2.0.0/TeXline-2.0.0-Portable-x64.zip) or the [full ZIP](https://github.com/novak382/TeXline/releases/download/v2.0.0/TeXline-2.0.0-Portable-x64-Full.zip). Both include the same editor and illustrated guide. The full ZIP adds 12 offline videos and weighs 26.38 MB.
3. Extract the entire ZIP to a new folder and open `TeXline.exe`. Keep `dist/` and `WebView2Loader.dll` next to it.

The Windows build is unsigned. Compare the ZIP hash with [SHA256SUMS](https://github.com/novak382/TeXline/releases/download/v2.0.0/SHA256SUMS) before running it.

```powershell
Get-FileHash .\TeXline-2.0.0-Portable-x64.zip -Algorithm SHA256
```

## Build from source

The frontend uses TypeScript, CodeMirror 6, KaTeX and PDF.js. The C++20 host uses Win32 and WebView2. On Windows, install Node.js, Python 3.9+ and WSL with an `Ubuntu-24.04` distribution. The build script expects MXE's `x86_64-w64-mingw32.static` toolchain under `/usr/lib/mxe/usr/bin`.

```powershell
npm ci
npm run build
python build_native.py
python tools/package_portable.py
```

Run `release/TeXline-v2.exe` to test the build. The last command writes both ZIPs and their checksums to `release/packages/2.0.0/`. To keep earlier packages, pass a fresh output directory as an argument.

[Report a bug](https://github.com/novak382/TeXline/issues) · [Build and verification notes](docs/BASELINE.md)
