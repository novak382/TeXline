# Contributing to TeXline

Start with a small reproduction and the affected platform. Use a disposable project and a fresh application profile. Never attach personal manuscripts, pairing codes, local credentials or signing files.

## Shared editor

Use Git, Node.js 24, npm and Python 3.10 or newer. Run these commands at the repository root.

```sh
npm ci
npm run build
python tools/sync_version.py --check
python tools/check_rpc_schema.py
node tools/test_website_v21.mjs
```

The shared editor lives in `src/`. Vite produces `dist/`. The native host provides filesystem, compilation and other desktop services. The separate static website lives in `website/`.

## Windows

Use Windows x64 with WebView2 Runtime and a WSL distribution named `Ubuntu-24.04`. The default build expects [MXE](https://mxe.cc/) static x86-64 GCC, windres and zlib under `/usr/lib/mxe/usr/`. Check for `/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-g++` and the matching `windres`. The optional `TEXLINE_ZIG` build path is separate.

After the shared build, run in Windows PowerShell.

```powershell
python tools/fetch_webview2.py
python build_native.py
```

The SDK helper downloads Microsoft.Web.WebView2 1.0.4370.26 from NuGet, checks the package SHA-256 and extracts only the headers, x64 loader and license. For offline use, pass a local `.nupkg` as the first argument. Keep `release/TeXline-v2.exe`, `release/WebView2Loader.dll` and `release/dist/` together. Use a local TeX distribution to compile documents. Packaging an installer also requires NSIS 3.

Run `npm test` for the offline regressions and follow the [Windows build and verification notes](docs/WINDOWS_RELEASE.md) to check a clean source snapshot. The opt-in Live Writing benchmarks send synthetic prompts to Codex and consume account quota.

## Apple

Follow the [Apple guide](apple/README.md) on macOS with Xcode and XcodeGen. Use your own signing team and identifiers. The source includes the companion service and iOS targets. Generated archives, certificates and provisioning profiles stay local.

## Pull requests

Describe the change, platforms tested and any untested behavior. Keep formatting changes separate from functional changes. For editor changes, verify file recovery and undo on disposable documents. For UI work, include light and dark screenshots without personal data.

Only submit work you have the right to contribute. Unless explicitly identified as a third-party work with its own compatible terms, contributions are offered under AGPL-3.0-only. Preserve all required notices. See [project marks](TRADEMARK.md) before distributing a fork.
