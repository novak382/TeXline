# Changelog

## 2.3.6 · Windows · 2026-12-31

- Live Writing now supports queued submission, explicit excerpts, revision follow-up,
  local comparison without a model call, and request usage when reported by Codex.
- Preserve in-flight edits and selection, release distant PDF surfaces sooner, and
  keep Reader controls contextual. Apple uses the shared editor build.
- Speed up exact save-point comparisons after local edits and render small pages together on direct PDF jumps within a bounded pixel budget.
- Flag common changes to labels and citations for review. Expand the Windows regression checks to 44 suites.

## 2.3.5 · Windows source preview

- Stream a Codex draft into the editor, review changes by hunk, undo the last accepted turn without discarding unrelated typing, and locate the change in the compiled PDF.
- Read a PDF directly in TeXline, annotate a copy, and use the same navigation tools in editor previews.
- Load chat history on demand and isolate text-only writing sessions from optional tools. See [Windows verification](docs/WINDOWS_RELEASE.md).
- Check SDK hashes, the native and frontend source identities, and the complete Windows payload before packaging.

## 2.3.1 · 2026-12-28

- [Windows x64](docs/V2.3.1_PREVIEW.md) includes Paper Map, local table edits and project bibliography checks.
- [Mac preview and iPad / iPhone source](apple/README.md) include a universal Mac installer, native window controls and revised PDF annotation handling.
- [Downloads and SHA-256 checksums](https://texline.dev/release)

## Source publication

- Published the Windows, macOS, iOS, local companion, shared editor and website sources under [AGPL-3.0-only](LICENSE), with separate [brand guidelines](TRADEMARK.md).
- Added [build instructions](CONTRIBUTING.md), [third-party notices](ACKNOWLEDGEMENTS.md) and a checksum-verified WebView2 SDK restore step. Existing release downloads are unchanged.

## 2.3.0 · MCP v2 Optical Takeover, Precision SyncTeX Optics & Pure-Subtraction Craft (2026-12-22)

### Windows (`windows-v2.3.0-setup`)
- **MCP v2 dual-window optical takeover**: Expanded `TeXline --mcp` to 10 tools with read-only `trace_impact` layout verification and SHA-256-checked `revert_agent_turn` rollback, zero-polling dual-window telemetry, borderless sculpted-light optics (zero visual delta at rest, hidden in Focus mode), instant `Esc`/typing human yield, and 17 concurrency/security fixes.
- **Antigravity one-click MCP & simplified cloud sync**: Added Antigravity (`~/.gemini/config/mcp_config.json`) to the first-screen one-click MCP client list alongside Codex, Claude Code, Claude Desktop, and Cursor; collapsed the cloud-folder right-click compile menu to strictly 2 choices (**Local preview** / **Write directly to cloud**).
- **Living mark `137_`, SyncTeX optical beam & pure-subtraction UI**: Introduced the `137_` current-line mark with cross-window GPU SyncTeX comet beam and split-divider prism refraction, single-tier top bar, hierarchical Paper Structure Map outline (`1.1 ms` median at 2,000 items), long-document lag fixes, instant live-preview settings, quiet auto-hide status bubble, and translucent 6-theme AI glass drawer.
- **Glass formula bubble & lean Chinese warm compile**: Added spring-kinetic liquid-glass formula preview bubbles with on-demand Snell refraction and single-slot Chinese warm compilation (~32% faster first compile, ~80% lower prewarm memory on tested drafts).
- Installer: `TeXline-2.3.0-Setup-x64.exe` (`3.55 MB`, `3,552,599` bytes, SHA-256 `F821AB737ED0A8C63F5DC32A3E0044053891F1F2A985789340C6A7B004FB6045`; installed footprint `9.63 MB`, `286` files; `TeXline.exe` `2.42 MB`, SHA-256 `A1E4AEE11C7298B9ACFB5870A1B52603A409A5082A787E49B42B463567373126`). Full notes in [docs/V2.3_RELEASE_NOTES.md](docs/V2.3_RELEASE_NOTES.md).

---

## Apple 2.2.0 · 2026-12-20

[Mac build 11](https://github.com/novak382/TeXline/releases/tag/macos-v2.2.0-build.11) · [TeXline Remote build 10](https://github.com/novak382/TeXline/releases/tag/ios-v2.2.0-build.10)

| Download | Bytes | SHA-256 |
|---|---:|---|
| [TeXline-2.2.0-macOS-11-arm64-Preview.dmg](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-arm64-Preview.dmg) | 3,739,179 | `5f6de836d7e627924ece858a7e8af6f971b625e2931a174ee1bfaa4ff6d022fa` |
| [TeXline-2.2.0-macOS-11-arm64-Preview.zip](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-arm64-Preview.zip) | 4,221,966 | `1c9b8ab37cc7e521466ab3214b43a7a5b0104d057d8cc6a9b2826aad6bbf4b8f` |
| [TeXline-2.2.0-macOS-11-x86_64-Preview.dmg](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-x86_64-Preview.dmg) | 3,827,427 | `83c1776a994ccee2ce490a6e0bf2c3fb0ef6b26676b58d3b66f9afe736494fdc` |
| [TeXline-2.2.0-macOS-11-x86_64-Preview.zip](https://github.com/novak382/TeXline/releases/download/macos-v2.2.0-build.11/TeXline-2.2.0-macOS-11-x86_64-Preview.zip) | 4,280,295 | `e71503c28b2d9d622ab6ef3430d93ff3e2ffbf361f8578c4c7bc1e0e50a7d09f` |
| [TeXline-Remote-2.2.0-iOS-10-Source.zip](https://github.com/novak382/TeXline/releases/download/ios-v2.2.0-build.10/TeXline-Remote-2.2.0-iOS-10-Source.zip) | 3,592,316 | `76999b7ccda646b21666c444a0868157e01570ac5eb650c41a7b5c36c39d10cf` |

The two Mac installers replace the 104.00 MB Universal DMG. The iOS source package replaces the 33.66 MB archive. Quick Connect now runs on Swift Network.framework. Six bilingual SVG guides replace the video assets. Local Agent Control supports interactive MCP and CLI sessions in the direct build.

Verified 110 desktop RPC names, 36 Mac menu commands, 7 native contract vectors, 21 reference Companion checks and 280 bundled frontend files. Tested the hidden Mac editor and PDF windows, local review suggestions, iPhone and iPad simulators, native pairing and review upload, and a fresh simulator build from the iOS ZIP.

Both Mac downloads are ad hoc signed and unnotarized. Gatekeeper rejected both. Store archives are unsigned. No TestFlight upload. Intel hardware, camera pairing, Apple Pencil, physical multi-display and input method behavior remain unverified.

All notable public releases and architecture milestones for TeXline are documented here in reverse chronological order.

Current release artifacts and SHA-256 checksums are published on [GitHub Releases](https://github.com/novak382/TeXline/releases) and [texline.dev/release.html](https://texline.dev/release.html).

---

## 2.2.0 · 3.45 MB Native Slimming, Local AI MCP/CLI & Architecture Consolidation (2026-12-20)

### Windows (`windows-v2.2.0-setup`)
- **92.9% smaller installer & zero bundled Node.js**: Replaced the bundled Node.js Companion runtime with a native Win32 C++20 `Winsock2` server (and Swift `Network.framework` on macOS), rebuilt all 6 bilingual walkthroughs as crisp pure vector SVG animations (removing 24 offline MP4/WebP files), converted Geist fonts to `woff2`, pruned legacy KaTeX `.ttf`/`.woff` fonts, and enabled `-Os -s -Wl,--gc-sections` stripping while keeping full offline PDF.js `cmaps` and `standard_fonts`.
- **Local AI Agent control plane**: Added headless `TeXline --mcp` (standard JSON-RPC 2.0 `stdio` MCP server) and `TeXline ctl` CLI backed by an opt-in `127.0.0.1` authenticated loopback channel (`get_workspace_state`, `get_structure`, `compile`, `run_preflight`, `inspect_pdf_region`, `render_pdf_page`, `propose_edit` via Track Changes, and `navigate`), plus one-click lossless setup in **Settings → AI Linkage** for Codex, Claude Code, Claude Desktop, and Cursor.
- **Editor, SyncTeX, AI drawer & completion upgrades**: Added conflict-free `Alt+Click` and `Ctrl+Alt+J` forward SyncTeX jump with `.synctex.gz` always isolated inside `.texline-cache`; fixed Fit Content PDF centering using measured ink bounds; redesigned the AI drawer with multi-turn history, safe Markdown/KaTeX rendering, inline mini-diffs, smart language detection, and automatic project `AGENTS.md` loading (`<= 8 KB`); expanded LaTeX completion to 250+ commands with `.aux` numbers, `.bib` previews, and project file paths.
- **Hardening & single-source architecture**: Closed 28 P0 security and reliability issues and consolidated strict 1:1 `zh-CN`/`en` i18n catalogs, single-source versioning, 62-field settings schema, unified command/shortcut/menu registry, semantic theme tokens, three-platform RPC schema, and hidden-desktop geometric invariants.
- Installer: `TeXline-2.2.0-Setup-x64.exe` (`3.45 MB`, `3,450,142` bytes, SHA-256 `830631E18A25DA14423804BF1E76E5E823BF4DFAD33E2F4B0F1CF945D5DFE652`; installed footprint `9.30 MB`).

---

## 2.1.0 · Sub-Second Real-TeX Preview, Craft & Performance (2026-12-20)

### Windows (`windows-v2.1.0-setup`)
- Added **sub-second real-TeX local preview** powered by prewarmed disposable native TeX workers (`PreviewManager`) and an auto-cropped authentic PDF preview lens for equations, theorems, TikZ figures, and Beamer frames without saving your `.tex` file.
- Upgraded the PDF viewer with cursor-anchored two-stage GPU zoom (inline dock readout feedback), off-main-thread Web Worker optical onion diff, two-phase non-flashing reload when page counts change, and smart multi-key citation merging in Point to cite.
- Added live `.aux` ghost equation/theorem numbers (auto-hidden in Focus mode), paired `\begin`/`\end` sync rename, `$` math surround, smart `\label{}` context prefixes, single-row error quick-fix routing AI fixes strictly through inline Track Changes, arXiv/DOI BibTeX lookup, TSV/CSV/Excel table paste (`booktabs`/`siunitx`), Beamer keyboard reorder, and manuscript preflight checks.
- Refined the top bar and concentric tab strip hierarchy, eliminated full-line warning squiggles and phantom PDF scrollbars, and optimized 15-chapter book warm cache refreshes to `6.8 ms`.
- Installer: `TeXline-2.1.0-Setup-x64.exe` (`48.71 MB`, SHA-256 `EEF367B00A3B9479A77AB7CCA7EE69B9C9DD28772B336F12B4EA01D461B42896`).

---

## 2.0.1 · Multi-Platform & Quick Connect (2026-12-14 – 2026-12-15)

### Windows (`windows-v2.0.1-setup`)
- Shipped a single per-user NSIS installer (`TeXline-2.0.1-Setup-x64.exe`, `48.62 MB`, no administrator privileges required) with isolated per-user profiles under `%LOCALAPPDATA%\TeXline\User Data`.
- Bundled the Quick Connect runtime (`Node.js 24.24.0`) and 12 offline bilingual walkthrough demos directly into the installer so desktop-to-iOS pairing works out of the box without installing Node.js separately.
- Restored double-click on PDF text for inverse SyncTeX jump while preserving click-drag text selection and hyperlink clicks.

### macOS Preview (`macos-v2.0.1-build.10`)
- Introduced a native Swift 6 + AppKit + WKWebView dual-window Universal (`arm64` / `x86_64`) preview for macOS 14+, progressing across preview builds 3, 4, 6, 9, and 10:
  - **Build 3–4**: Initial Universal preview, native dual windows, MacTeX / SyncTeX integration, Keychain credentials, and LAN Quick Connect.
  - **Build 6**: Native system appearance tracking (Light / Dark / System) independent of PDF paper tint.
  - **Build 9**: Six bilingual AppKit walkthrough recordings (`⌘K` → **Get Started**) and review persistence fixes.
  - **Build 10 (DirectRelease DMG)**: Drag-to-Applications disk image (`104.00 MB`) bundling the universal Quick Connect runtime (`Node.js 24.24.0`) with full support for local CLI assistants, custom commands, and SSH remote compilation.

### iPad & iPhone Companion (`ios-v2.0.1-build.9`)
- Built `TeXline Remote` (SwiftUI, iPadOS / iOS 17+) across preview builds 3, 8, and 9:
  - **iPad**: Local Wi-Fi QR pairing, source editing with a dedicated LaTeX symbol bar and remote desktop compilation (`⌘Return`), live PDF refresh, and Apple Pencil markup returned as a separate non-destructive `*-review-*.pdf` copy.
  - **iPhone**: Dedicated offline and paired PDF reader with full-text search, text highlights, page notes, bookmarks, and annotated PDF export.

### Licensing & Portal
- Adopted the [TeXline Personal Research License v1.0](docs/licenses/Legacy-Personal-Research.txt) (free for personal, non-commercial research, study, and evaluation) and reorganized `novak382/TeXline` into the official release, documentation, and community portal.

---

## 2.0.1 · Post-Compile Optical Comparison, Point to Cite & Draft Recovery (2026-12-12 – 2026-12-13)

- **Post-compile optical diff (`Shift+B`)**: Added 0ms Light-Table comparison between consecutive builds, supporting both tracing-paper red/blue overlay and an interactive split curtain to inspect layout and pagination shifts immediately.
- **Point to Cite (`Ctrl+Shift-click` / `Ctrl+Alt+R`)**: Click any labeled equation or theorem in the PDF to insert `\eqref{...}` or `\ref{...}` at the editor cursor without stealing focus from the PDF window, backed by recursive `.aux` label resolution.
- **Save & draft reliability**: Protected queued saves across IME composition, external reloads, and tab switches; added automatic local crash-draft checkpoints (**Open copies**); accelerated multi-file project rescans.

---

## 2.0.0 · Standalone Native Rewrite & Inline AI Diff Review (2026-12-09 – 2026-12-12)

- **Architecture rewrite**: Rebuilt TeXline from its 1.x Qt/TeXworks lineage into a standalone native Win32 C++20 + WebView2 + TypeScript + CodeMirror 6 + KaTeX + PDF.js editor, reducing the native Windows core binary from ~65 MB to `5.97 MB`.
- **Inline AI & external-edit diff review**: Added hunk-by-hunk accept/reject review directly in local `.tex` source files for AI suggestions (Codex CLI, Claude Code, Gemini CLI, Ollama, or OpenAI-compatible endpoints) and external disk edits detected via zero-polling `ReadDirectoryChangesW` with SHA-256 atomic saves.
- **Smart compilation & cloud-folder isolation**: Automatic multi-pass compilation with BibTeX/Biber and cross-reference convergence, isolated `.texline-cache` build artifacts, 1-click PDF publish for cloud-synced folders, conflict-copy detection, and optional SSH remote compilation.
- **Reading & layout polish**: Transparent PDF TextLayer selection, cropped hyperlink hover previews, in-editor `\eqref` KaTeX peek, 6 color palettes (with `#fcfaf6` warm paper in Focus mode), optional single-window split view alongside the dual-window default, and book-scale performance tuning (~50,000-line manuscripts and 150-page PDFs).
- Published `v2.0.0` portable Windows packages (`7.76 MB` standard ZIP / `26.38 MB` full ZIP with 12 offline videos) and launched the redesigned bilingual `texline.dev` site.

---

## 1.0.0 Maintenance Update (`v1.0.0-20261028`, 2026-10-24 – 2026-10-28)

- Added on-demand TikZ visual construction tools (constrained tangents, path intersections, draggable labels, and dashed-line fidelity) and multi-file switching.
- Stabilized Beamer slide workflows: preserved fitted slide previews across recompilation, mapped cover/included/grouped frames cleanly, and kept active frame views consistent across slide reordering, cut/paste, and undo/redo.
- Invalidated stale PDF mappings when included files changed, with safe fallback for unrecognized template structures.

---

## 1.0.0 · First Public Release & 1.x Iteration Series (2026-10-10 – 2026-10-24)

- **First public Windows release (`v1.0.0`, published 2026-10-23)**: Free local Windows LaTeX editor for notes, papers, and Beamer talks with English, Simplified Chinese, and Traditional Chinese interfaces (`TeXline-1.0.0-Setup-x64.exe` and Portable ZIP).
- **1.x polish series (`v1.0.1` – `v1.1.11`)**:
  - Local LaTeX command & snippet completion (4,755 commands and 208 snippets), long-document input optimization, and 298-page PDF responsiveness.
  - Dual-window side-by-side layout, pure-source Focus mode, Beamer slide mode with live frame previews, article structure sidebar, inline vector formula previews, LaTeX annotations, visual object editing, intent search, and guided onboarding.
