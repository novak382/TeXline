"""Build the single per-user Windows setup executable with NSIS 3."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "release"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]


def collect_files() -> dict[str, bytes]:
    if __package__:
        from .windows_release import build_info
    else:
        from windows_release import build_info
    expected = build_info(BUILD)["files"]
    files = {
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
        "ThirdPartyNotices.txt": (
            (ROOT / "apple/Shared/ThirdPartyNotices.txt").read_bytes()
            + b"\n\nMicrosoft WebView2 SDK\n"
            + (ROOT / "native/vendor/webview2/LICENSE.txt").read_bytes()
            + b"\n\nTeXline Reader\n"
            + (ROOT / "public/reader-licenses.txt").read_bytes()
        ),
        "TeXline.exe": (BUILD / "TeXline-v2.exe").read_bytes(),
        "WebView2Loader.dll": (BUILD / "WebView2Loader.dll").read_bytes(),
    }
    files["iPad-Remote.md"] = (ROOT / "docs" / "IPAD_REMOTE.md").read_bytes()
    for path in sorted((BUILD / "dist").rglob("*")):
        if path.is_file():
            files[path.relative_to(BUILD).as_posix()] = path.read_bytes()
    files[".texline-installed"] = (VERSION + "\n").encode("ascii")
    observed = {("TeXline-v2.exe" if key=="TeXline.exe" else key):sha256(data).hexdigest()
                for key,data in files.items() if key.startswith("dist/") or key in ("TeXline.exe","WebView2Loader.dll")}
    if observed != expected:
        raise ValueError("Release changed while staging the setup files")
    return files


def package(output: Path, makensis: str) -> None:
    files = collect_files()
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    target = output / f"TeXline-{VERSION}-Setup-x64.exe"
    sums = output / "SHA256SUMS"
    if target.exists() or sums.exists():
        raise FileExistsError("Choose a new output directory")
    with TemporaryDirectory(prefix="texline-setup-") as directory:
        stage = Path(directory)
        payload = stage / "app"
        cleanup = []
        folders = set()
        for key, data in files.items():
            rel = Path(key)
            if rel.is_absolute() or rel.drive or ".." in rel.parts or any(c in key for c in '$*?":'):
                raise ValueError(f"Invalid setup input: {key}")
            dest = payload / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            cleanup.append(f'Delete "$INSTDIR\\{rel}"')
            folders.update(str(parent) for parent in rel.parents if parent != Path("."))
        for folder in sorted(folders, key=len, reverse=True):
            cleanup.append(f'RMDir "$INSTDIR\\{folder}"')
        instructions = stage / "remove.nsh"
        instructions.write_text("\n".join(cleanup)+"\n", encoding="utf-8-sig")
        kb = (sum(map(len, files.values())) + 1023) // 1024
        subprocess.run([
            makensis, "/V2", "/INPUTCHARSET", "UTF8", f"/DVERSION={VERSION}",
            f"/DOUTPUT={target}", f"/DPAYLOAD={payload}", f"/DSIZE_KB={kb}",
            f"/DAPPICON={ROOT / 'native/src/texline.ico'}", f"/DREMOVE_FILES={instructions}",
            str(ROOT / "tools/windows_setup.nsi"),
        ], check=True)
    digest = sha256(target.read_bytes()).hexdigest()
    with sums.open("x", encoding="ascii", newline="\n") as out:
        out.write(f"{digest}  {target.name}\n")
    print(target.name, target.stat().st_size, "bytes", digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?", default=BUILD / "packages" / VERSION)
    parser.add_argument("--makensis", default="makensis.exe", help="Path to NSIS 3 makensis.exe")
    args = parser.parse_args()
    package(args.output, args.makensis)
