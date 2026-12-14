"""Package the Windows editor and the self-contained Quick Connect edition."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "release"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
NODE = "node-v24.24.0-win-x64"
NODE_SHA256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"


def runtime(path: Path) -> dict[str, bytes]:
    # Read and verify the same archive, without installing Node or unpacking npm.
    with path.open("rb") as stream:
        if sha256(stream.read()).hexdigest() != NODE_SHA256:
            raise ValueError(f"Expected the official {NODE}.zip")
        stream.seek(0)
        with ZipFile(stream) as archive:
            return {f"runtime/{name}": archive.read(f"{NODE}/{name}")
                    for name in ("node.exe", "LICENSE")}


def collect_files() -> dict[str, bytes]:
    files = {
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
        "ThirdPartyNotices.txt": (ROOT / "apple/Shared/ThirdPartyNotices.txt").read_bytes(),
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


def package(output: Path, node_zip: Path) -> None:
    embedded = runtime(node_zip)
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
            if full:
                for name, data in embedded.items():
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?", default=BUILD / "packages" / VERSION)
    parser.add_argument("--node-zip", type=Path, required=True, help=f"Official {NODE}.zip")
    args = parser.parse_args()
    package(args.output, args.node_zip)
