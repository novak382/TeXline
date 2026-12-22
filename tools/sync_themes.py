#!/usr/bin/env python3
"""Sync TeXline theme palettes & semantic tokens from src/ui/themes.json (SSoT) to:
  1. native/src/theme_gen.h             (Windows DWM caption & dark chrome resolver)
  2. apple/Shared/ThemePaletteGen.swift (Apple native window/chrome palette metadata)
  3. src/styles/theme.css               (@generated:themes-start .. @generated:themes-end block)

Usage:
  python -X utf8 tools/sync_themes.py
  python -X utf8 tools/sync_themes.py --check
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
THEMES_JSON = ROOT / "src" / "ui" / "themes.json"
START_MARKER = "/* @generated:themes-start (source: src/ui/themes.json) */"
END_MARKER = "/* @generated:themes-end */"


def load_manifest() -> dict:
    return json.loads(THEMES_JSON.read_text(encoding="utf-8"))


def render_theme_gen_h(manifest: dict) -> str:
    palettes = manifest["palettes"]
    default_pal = next(p for p in palettes if p["id"] == "light-classic")
    r0, g0, b0 = default_pal["nativeChrome"]["captionRgb"]
    lines = [
        "#pragma once",
        "// Auto-generated from src/ui/themes.json by tools/sync_themes.py — DO NOT EDIT MANUALLY.",
        "#include <windows.h>",
        "#include <string>",
        "",
        f"constexpr COLORREF TEXLINE_DEFAULT_CAPTION_COLOR = RGB({r0}, {g0}, {b0});",
        "",
        "inline bool resolveThemePaletteChrome(const std::string& paletteId, bool& outDark, COLORREF& outCaption) {",
    ]
    for idx, pal in enumerate(palettes):
        pid = pal["id"]
        dark = "true" if pal["nativeChrome"]["dark"] else "false"
        r, g, b = pal["nativeChrome"]["captionRgb"]
        kw = "if" if idx == 0 else "else if"
        lines.append(f'    {kw} (paletteId == "{pid}") {{ outDark = {dark}; outCaption = RGB({r}, {g}, {b}); return true; }}')
    lines.extend([
        f"    outDark = false; outCaption = TEXLINE_DEFAULT_CAPTION_COLOR; return false;",
        "}",
        "",
    ])
    return "\n".join(lines)


def render_swift_theme_gen(manifest: dict) -> str:
    palettes = manifest["palettes"]
    lines = [
        "// Auto-generated from src/ui/themes.json by tools/sync_themes.py — DO NOT EDIT MANUALLY.",
        "import Foundation",
        "",
        "struct TeXlineThemeChromeSpec: Sendable {",
        "    let id: String",
        "    let isDark: Bool",
        "    let captionHex: String",
        "    let r: Double",
        "    let g: Double",
        "    let b: Double",
        "}",
        "",
        "enum TeXlineThemeManifest {",
        "    static let palettes: [TeXlineThemeChromeSpec] = [",
    ]
    for pal in palettes:
        pid = pal["id"]
        dark = "true" if pal["nativeChrome"]["dark"] else "false"
        hx = pal["nativeChrome"]["captionHex"]
        r, g, b = pal["nativeChrome"]["captionRgb"]
        lines.append(
            f'        TeXlineThemeChromeSpec(id: "{pid}", isDark: {dark}, captionHex: "{hx}", '
            f"r: {r / 255.0:.6f}, g: {g / 255.0:.6f}, b: {b / 255.0:.6f}),"
        )
    lines.extend([
        "    ]",
        "",
        "    static func chrome(for id: String) -> TeXlineThemeChromeSpec {",
        "        palettes.first { $0.id == id } ?? palettes[0]",
        "    }",
        "}",
        "",
    ])
    return "\n".join(lines)


def render_css_block(manifest: dict) -> str:
    out = [START_MARKER]
    for pal in manifest["palettes"]:
        out.append(f"{pal['selector']} {{")
        for k, v in pal["tokens"].items():
            out.append(f"  {k}: {v};")
        out.append("}")
    fw = manifest.get("focusWarm", {})
    if "light" in fw:
        out.append(".shell.focus-mode.focus-warm {")
        for k, v in fw["light"].items():
            out.append(f"  {k}: {v};")
        out.append("}")
    if "dark" in fw:
        out.append(":root.theme-dark .shell.focus-mode.focus-warm {")
        for k, v in fw["dark"].items():
            out.append(f"  {k}: {v};")
        out.append("}")
    out.append(END_MARKER)
    return "\n".join(out)


def sync_file(path: Path, expected: str, check_only: bool) -> bool:
    current = path.read_text(encoding="utf-8") if path.exists() else None
    if current == expected:
        return True
    if check_only:
        print(f"OUT OF SYNC: {path.relative_to(ROOT).as_posix()}", file=sys.stderr)
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(expected, encoding="utf-8", newline="\n")
    print(f"Synced {path.relative_to(ROOT).as_posix()}")
    return True


def sync_theme_css(manifest: dict, check_only: bool) -> bool:
    css_path = ROOT / "src" / "styles" / "theme.css"
    raw = css_path.read_text(encoding="utf-8")
    block = render_css_block(manifest)
    if START_MARKER in raw and END_MARKER in raw:
        s = raw.index(START_MARKER)
        e = raw.index(END_MARKER) + len(END_MARKER)
        updated = raw[:s] + block + raw[e:]
    else:
        # Insert directly before first `:root {`
        idx = raw.find(":root {")
        if idx < 0:
            raise ValueError("Could not find :root { in src/styles/theme.css")
        updated = raw[:idx] + block + "\n" + raw[idx:]
    if updated == raw:
        return True
    if check_only:
        print("OUT OF SYNC: src/styles/theme.css (@generated:themes block)", file=sys.stderr)
        return False
    css_path.write_text(updated, encoding="utf-8", newline="\n")
    print("Synced src/styles/theme.css (@generated:themes block)")
    return True


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    manifest = load_manifest()
    ok = True
    ok = sync_file(ROOT / "native" / "src" / "theme_gen.h", render_theme_gen_h(manifest), args.check) and ok
    ok = sync_file(ROOT / "apple" / "Shared" / "ThemePaletteGen.swift", render_swift_theme_gen(manifest), args.check) and ok
    ok = sync_theme_css(manifest, args.check) and ok
    if not ok:
        print("Theme sync check FAILED. Run: python -X utf8 tools/sync_themes.py", file=sys.stderr)
        return 1
    print(f"Theme single-source sync OK: {len(manifest['palettes'])} palettes synced to CSS, Win32, and Apple")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
