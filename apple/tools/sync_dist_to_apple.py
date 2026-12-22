#!/usr/bin/env python3
"""
Syncs the built Vite frontend (`dist/`) into `apple/Resources/dist/` for Xcode bundling.
Run after `npm run build` on either Windows or macOS before archiving Xcode targets.
"""

from __future__ import annotations

import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC_DIST = ROOT / "dist"
DST_DIST = ROOT / "apple" / "Resources" / "dist"


def main() -> int:
    if not (SRC_DIST / "index.html").is_file():
        print(f"ERROR: {SRC_DIST / 'index.html'} not found. Run `npm run build` first.")
        return 1

    mac_dist = DST_DIST.parent / "macOS/dist"
    if mac_dist.exists():
        shutil.rmtree(mac_dist)
    if (DST_DIST.parent / "macOS").exists() and not any((DST_DIST.parent / "macOS").iterdir()):
        (DST_DIST.parent / "macOS").rmdir()

    if DST_DIST.exists():
        shutil.rmtree(DST_DIST)
    DST_DIST.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "LICENSE", DST_DIST.parent / "LICENSE")
    shutil.copytree(SRC_DIST, DST_DIST)

    files = [p for p in DST_DIST.rglob("*") if p.is_file()]
    total_bytes = sum(p.stat().st_size for p in files)
    print(f"Synced {len(files)} files ({total_bytes / (1024 * 1024):.2f} MB) -> {DST_DIST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
