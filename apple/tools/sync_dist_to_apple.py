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

    mac_media = ROOT / "apple/macOS/Onboarding"
    mac_dist = DST_DIST.parent / "macOS/dist"
    expected = {f"demo_{topic}_{lang}{suffix}"
                for topic in ("workspace", "ai", "sync", "tables", "beamer", "focus")
                for lang in ("zh", "en") for suffix in (".mp4", "_poster.webp")}
    for name in expected:
        media = mac_media / name
        if not media.is_file() or not media.stat().st_size or media.read_bytes() == (SRC_DIST / "onboarding" / name).read_bytes():
            raise RuntimeError(f"Missing or non-Mac guide media: {name}")

    if DST_DIST.exists():
        shutil.rmtree(DST_DIST)
    DST_DIST.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "LICENSE", DST_DIST.parent / "LICENSE")
    shutil.copytree(SRC_DIST, DST_DIST)

    # Keep the shared distribution intact. Only the Mac target bundles this copy.
    if mac_dist.exists():
        shutil.rmtree(mac_dist)
    shutil.copytree(SRC_DIST, mac_dist, ignore=shutil.ignore_patterns("onboarding"))
    (mac_dist / "onboarding").mkdir()
    for name in expected:
        shutil.copy2(mac_media / name, mac_dist / "onboarding" / name)
    print(f"Staged {len(expected)} macOS guide assets in {mac_dist}")

    files = [p for p in DST_DIST.rglob("*") if p.is_file()]
    total_bytes = sum(p.stat().st_size for p in files)
    print(f"Synced {len(files)} files ({total_bytes / (1024 * 1024):.2f} MB) -> {DST_DIST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
