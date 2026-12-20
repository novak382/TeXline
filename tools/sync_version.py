#!/usr/bin/env python3
"""Sync TeXline version from package.json (single source of truth) to native Windows & Apple files.

Usage:
  python -X utf8 tools/sync_version.py          # write/update generated files
  python -X utf8 tools/sync_version.py --check  # exit non-zero if any generated file is out of sync
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def read_package_version() -> tuple[str, int, int, int]:
    pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    ver = str(pkg.get("version", "")).strip()
    m = SEMVER_RE.match(ver)
    if not m:
        raise ValueError(f"package.json version must be MAJOR.MINOR.PATCH, got {ver!r}")
    return ver, int(m.group(1)), int(m.group(2)), int(m.group(3))


def render_version_gen_h(ver: str, major: int, minor: int, patch: int) -> str:
    return (
        "#pragma once\n"
        "// Auto-generated from package.json by tools/sync_version.py — DO NOT EDIT MANUALLY.\n"
        f"#define TEXLINE_VERSION_MAJOR {major}\n"
        f"#define TEXLINE_VERSION_MINOR {minor}\n"
        f"#define TEXLINE_VERSION_PATCH {patch}\n"
        f'#define TEXLINE_VERSION_STR "{ver}"\n'
        f'#define TEXLINE_VERSION_WSTR L"{ver}"\n'
        f'#define TEXLINE_VERSION_RC_STR "{ver}.0"\n'
        f'#define TEXLINE_VERSION_UA_WSTR L"TeXline/{ver}"\n'
    )


def render_xcconfig(ver: str) -> str:
    return (
        "// Auto-generated from package.json by tools/sync_version.py — DO NOT EDIT MANUALLY.\n"
        f"MARKETING_VERSION = {ver}\n"
    )


def render_app_version_swift(ver: str) -> str:
    return (
        "// Auto-generated from package.json by tools/sync_version.py — DO NOT EDIT MANUALLY.\n"
        "import Foundation\n\n"
        "enum TeXlineVersion {\n"
        f'    static let fallback = "{ver}"\n'
        "    static var current: String {\n"
        '        if let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, !v.isEmpty {\n'
        "            return v\n"
        "        }\n"
        "        return fallback\n"
        "    }\n"
        "}\n"
    )


def render_app_manifest(existing: str, ver: str) -> str:
    updated, count = re.subn(
        r'(<assemblyIdentity\b[^>]*\bversion=")[^"]+(")',
        rf"\g<1>{ver}.0\g<2>",
        existing,
        count=1,
    )
    if count != 1:
        raise ValueError("Could not locate <assemblyIdentity version=...> in native/src/app.manifest")
    return updated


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


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Verify generated files match package.json without writing")
    args = parser.parse_args()

    ver, major, minor, patch = read_package_version()
    manifest_path = ROOT / "native" / "src" / "app.manifest"
    manifest_expected = render_app_manifest(manifest_path.read_text(encoding="utf-8"), ver)

    targets = [
        (ROOT / "native" / "src" / "version_gen.h", render_version_gen_h(ver, major, minor, patch)),
        (manifest_path, manifest_expected),
        (ROOT / "apple" / "Config" / "Version.xcconfig", render_xcconfig(ver)),
        (ROOT / "apple" / "Shared" / "AppVersion.swift", render_app_version_swift(ver)),
    ]

    ok = True
    for p, content in targets:
        if not sync_file(p, content, args.check):
            ok = False

    if not ok:
        print(f"Version sync check FAILED (package.json={ver}). Run: python -X utf8 tools/sync_version.py", file=sys.stderr)
        return 1
    print(f"Version single-source sync OK: {ver} ({len(targets)} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
