# TeXline v2

[简体中文](README.zh-CN.md) · [Showcase Video (MP4)](docs/media/TeXline-v2-showcase.mp4)

A modern, quiet, local-first Windows x64 LaTeX editor built completely from scratch — **no longer based on TeXworks or Qt**.

- **Runtime:** Native Win32 C++20 host + WebView2 (`Chromium / Skia / DirectWrite`) + TypeScript + CodeMirror 6 + KaTeX + PDF.js (~11.5 MB total footprint)
- **Zero AI / Zero Cloud / Zero Bloat:** 100% offline local editing, completion off by default, zero background polling, zero permanent toolbar clutter.

![TeXline v2.3 Showcase](docs/media/TeXline-v2-showcase.gif)

## Key Capabilities (v2.3)

- **Cold Achromatic Normal Mode × Warm-Lamp Focus Sanctuary:** Cool neutral normal chrome (`#f7f8fa` / `#ffffff` / `#0d0f12`), single borderless pure-icon titlebar (`topNonClientHeightPx = 0`), flat underline tabs, open preamble bar, muted plain-text shortcuts, and zero bloated capsules; warmth is reserved exclusively for `F11` Focus Mode (`#f8f2e7` lamp-lit manuscript with zero idle controls). Continuous unbroken source stream by default (in-place Live Math optional).
- **Zero-Polling External Sync & Selective Hunk Merge:** Native Win32 `ReadDirectoryChangesW` watcher seamlessly syncs clean buffers while preserving scroll/cursor with 1-click status-bar hunk review, or opens per-hunk 3-way selective merge when local edits exist.
- **Custom Macro KaTeX Preview & Authoring Speedups:** Extracts `\newcommand`, `\DeclareMathOperator`, and `\def` macros from preambles and local `\input` files into KaTeX previews and the Formula Studio; adds 6-tier delimiter cycling (`Alt+]` / `Alt+[`), clipboard image paste (`Ctrl+V` -> `figures/`), drag-and-drop asset filing, preamble magic-engine controls, and cache clean/rebuild.
- **Separate Pure-White PDF Window & Pro Reader:** 100% TeX font fidelity (`useSystemFonts: false`, offline `cmaps` & `standard_fonts`), flicker-free offscreen double-buffered refresh, optional quiet auto-typeset, per-project dual-window geometry & reading-state memory, calibrated soft-invert night mode, and an `Alt`-hold 2.5× true vector loupe.
- **Pre-Flight Manuscript Check & One-Click `latexdiff`:** Sub-millisecond static manuscript check (`Ctrl+Shift+L`) with safe auto-fixes, plus isolated `latexdiff` red/blue revision PDF generation against Git history or local `.tex` baselines.
- **Complete On-Demand Research Suite:** Table (Excel paste), Formula/Matrix, Multi-Figure, TikZ Canvas, Pinned Certified PDF Theorem Reference, Beamer Slide Mode, lossless BibTeX/DOI/Zotero, Git staging, full bilingual UI switching, and zero-control Focus Mode.

## Build

```powershell
# 1. Frontend (TypeScript + Vite)
npm install
npm run build

# 2. Native Win32 C++20 Host (WSL Ubuntu + MXE mingw-w64; auto-syncs release/dist/)
python build_native.py
```

Output lands in `release/TeXline-v2.exe`, `release/WebView2Loader.dll`, and `release/dist/`.
