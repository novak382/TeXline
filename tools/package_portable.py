"""Package the Windows build with static or animated offline onboarding."""

from hashlib import sha256
import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "release"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]


def collect_files() -> dict[str, bytes]:
    files = {
        "TeXline.exe": (BUILD / "TeXline-v2.exe").read_bytes(),
        "WebView2Loader.dll": (BUILD / "WebView2Loader.dll").read_bytes(),
    }
    files["iPad-Remote.md"] = (ROOT / "docs" / "IPAD_REMOTE.md").read_bytes()
    for name in ("apple/companion/server.mjs", "apple/companion/windows.mjs"):
        files[name] = (BUILD / name).read_bytes()
    for path in sorted((BUILD / "dist").rglob("*")):
        if path.is_file():
            files[path.relative_to(BUILD).as_posix()] = path.read_bytes()
    guide = {f"dist/onboarding/demo_{step}_{lang}"
             for step in ("workspace", "ai", "sync", "tables", "beamer", "focus")
             for lang in ("en", "zh")}
    for stem in guide:
        for ext in (".mp4", "_poster.webp"):
            if not files.get(stem + ext):
                raise ValueError(f"Missing onboarding asset {stem + ext}")
    if files["dist/index.html"].count(b"<html ") != 1 or not any(
        b"dataset.onboarding" in data for name, data in files.items() if name.endswith(".js")
    ):
        raise ValueError("Rebuild the frontend and native host before packaging")
    return files


def package(output: Path) -> None:
    files = collect_files()
    output.mkdir(parents=True, exist_ok=True)
    checksums = []
    for full in (False, True):
        suffix = "-Full" if full else ""
        path = output / f"TeXline-{VERSION}-Portable-x64{suffix}.zip"
        with ZipFile(path, "x", compression=ZIP_DEFLATED, compresslevel=9) as archive:
            for name, data in files.items():
                if not full:
                    if name.startswith("dist/onboarding/demo_") and name.endswith(".mp4"):
                        continue
                    if name == "dist/index.html":
                        data = data.replace(b"<html ", b'<html data-onboarding="posters" ', 1)
                archive.writestr(name, data)
        with ZipFile(path) as archive:
            if bad := archive.testzip():
                raise ValueError(f"Failed CRC check for {bad}")
            print(path.name, path.stat().st_size, "bytes compressed,",
                  sum(entry.file_size for entry in archive.infolist()), "bytes extracted,",
                  len(archive.namelist()), "files")
        checksums.append(f"{sha256(path.read_bytes()).hexdigest()}  {path.name}\n")
    with (output / "SHA256SUMS").open("x", encoding="ascii", newline="\n") as sums:
        sums.writelines(checksums)


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("Usage: python tools/package_portable.py [empty-output-directory]")
    package(Path(sys.argv[1]) if len(sys.argv) == 2 else BUILD / "packages" / VERSION)
