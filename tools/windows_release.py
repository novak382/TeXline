"""Prepare a clean source tree, seal a matching build, or verify against a pinned manifest."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(p):
    with p.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def identity():
    for script in ("sync_version.py", "sync_themes.py"):
        subprocess.run([sys.executable, "-X", "utf8", "tools/"+script, "--check"], cwd=ROOT, check=True)
    return json.loads(subprocess.check_output(["node", "tools/build_identity.mjs"], cwd=ROOT))


def plain(p):
    require(not p.is_symlink() and not getattr(p.lstat(), "st_file_attributes", 0) & 1024,
            f"Redirected path: {p}")


def prepare(dest, tracked):
    dest = dest.resolve()
    require(not dest.is_relative_to(ROOT), "Use a fresh directory outside the checkout")
    info = identity()
    files = info["files"] + ["LICENSE", "apple/Shared/ThirdPartyNotices.txt", "docs/IPAD_REMOTE.md",
        "apple/macOS/LocalAgentControl.swift", "apple/Config/Version.xcconfig", "apple/Shared/AppVersion.swift", "apple/Shared/ThemePaletteGen.swift",
        "tools/windows_release.py", "tools/package_windows.py", "tools/windows_setup.nsi", "tools/release_tests.mjs",
        "tools/prepare_local_update.py", "tools/update_reader17.ps1", "tools/test_windows_setup.py",
        "tools/test_windows_release.py", "docs/WINDOWS_RELEASE.md", "docs/READER.md",
        "tools/bench_live_cli.py", "tools/bench_live_editor.py", "tools/guard_desktop.py", "tools/webview2_pins.json",
        "tools/fetch_webview2.py"]
    tests = re.findall(r"'([a-z0-9_]+)'", (ROOT/"tools/release_tests.mjs").read_text("utf-8").split("const suites=")[1].split(";")[0])
    require(tests, "Missing release tests")
    files.extend(f"tools/test_{name}.mjs" for name in tests)
    files.extend("tools/"+name for name in (
        "verify_live2.py","verify_live2.js","live9_check.py","hidden_desktop.py","verify_performance.py",
        "verify_editor_reader.py","verify_editor_reader.js","verify_mcp_takeover.py","verify_reading_history.py",
        "verify_reader_research.py","verify_reader_research.js","verify_reader_plus.py","verify_reader_plus.js",
        "verify_web_reader.py","verify_web_reader.js"))
    sdk = json.loads((ROOT/"tools/webview2_pins.json").read_text("utf-8"))
    for key, pin in sdk.items():
        require(key.startswith("native/vendor/webview2/") and Path(key).name in
                ("WebView2.h","WebView2EnvironmentOptions.h","WebView2Loader.dll","LICENSE.txt"),
                "Unexpected SDK input")
        require(key in info["files"] and digest(ROOT/key)==pin, "Missing or stale SDK file: "+key)
    if tracked:
        def git(*args):
            return subprocess.check_output(["git","-c","core.hooksPath=NUL","-c","core.fsmonitor=false",*args],cwd=ROOT)
        index = set(git("ls-files","-z").decode().split("\0"))
        missing = sorted(set(files) - index - set(sdk))
        require(not missing, f"{len(missing)} untracked inputs, including {missing[:6]}")
        require(not git("status","--porcelain","--untracked-files=no"),
                "Tracked files must match HEAD before publication")
    dest.mkdir(parents=True,exist_ok=False)
    for key in files:
        source = ROOT/key
        plain(source)
        out = dest/key
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, out)
        require(digest(source)==digest(out), f"Source changed: {key}")
    check = json.loads(subprocess.check_output(["node","tools/build_identity.mjs"],cwd=dest))
    require(info==check, "Incomplete or changing source tree")
    print("Source snapshot",len(files),info["sha256"],dest)


def inventory(folder):
    folder=folder.resolve()
    for item in [folder/"TeXline-v2.exe",folder/"WebView2Loader.dll",folder/"dist"]:
        plain(item)
    paths=[folder/"TeXline-v2.exe",folder/"WebView2Loader.dll"]
    for base,dirs,names in os.walk(folder/"dist",onerror=lambda e: (_ for _ in ()).throw(e)):
        for name in dirs+names: plain(Path(base)/name)
        paths.extend(Path(base)/name for name in names)
    files={p.relative_to(folder).as_posix():digest(p) for p in sorted(paths)}
    require(len({name.casefold() for name in files})==len(files), "Colliding file names")
    for key in ("dist/index.html","dist/reader.html","dist/texline-build.json"):
        require(key in files, "Missing "+key)
    return files


def build_info(folder):
    source = identity()["sha256"]
    version = json.loads((ROOT/"package.json").read_text("utf8"))["version"]
    pkg = json.loads((ROOT/"package-lock.json").read_text("utf8"))
    require(pkg["version"]==pkg["packages"][""]["version"]==version, "Version mismatch")
    meta = json.loads((folder/"dist/texline-build.json").read_text("utf8"))
    require(meta==dict(version=version,source=source), "Stale frontend")
    files=inventory(folder)
    require(files["WebView2Loader.dll"]==digest(ROOT/"native/vendor/webview2/WebView2Loader.dll"),"Wrong loader")
    native=json.loads((folder/"native-build.json").read_text("utf8"))
    require(native==dict(source=source,exe=files["TeXline-v2.exe"]), "Stale native build")
    return dict(version=version,source=source,files=files)


def seal(folder, manifest):
    info = build_info(folder)
    with manifest.open("x",encoding="utf8",newline="\n") as out:
        json.dump(info,out,sort_keys=True,indent=2)
        out.write("\n")
    print("Sealed",info["version"],len(info["files"]),digest(manifest))


def verify(folder, manifest, pin):
    data=manifest.read_bytes()
    require(hashlib.sha256(data).hexdigest()==pin.lower(), "Wrong manifest pin")
    info=json.loads(data)
    observed=inventory(folder)
    require(observed==info["files"], "Release file mismatch: "+str(sorted(set(observed.items()) ^ set(info["files"].items()))[:4]))
    print("Verified",info["version"],info["source"][:12],len(observed),"files")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="command",required=True)
    for action in ("prepare","seal","verify"):
        cmd=sub.add_parser(action)
        cmd.add_argument("folder",type=Path)
        if action=="prepare":cmd.add_argument("--tracked",action="store_true")
        else:cmd.add_argument("manifest",type=Path)
        if action=="verify":cmd.add_argument("pin")
    args=vars(parser.parse_args())
    action=args.pop("command")
    if action=="prepare":prepare(args["folder"],args["tracked"])
    elif action=="seal":seal(**args)
    else:verify(**args)
