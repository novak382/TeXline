"""Build an unsigned test executable on a fresh hosted Windows UCRT64 runner.

Production builds still go through build_native.py (WSL MXE). This wrapper shares
the application's source list and generated resources with the release compiler.
"""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import build_native as host


def run(*cmd, cwd=ROOT):
    subprocess.run(cmd, cwd=cwd, check=True)


def main():
    if os.name != "nt" or os.getenv("GITHUB_ACTIONS") != "true":
        raise SystemExit("Use build_native.py for local builds")
    source = json.loads(subprocess.check_output(["node", "tools/build_identity.mjs"], cwd=ROOT))
    dest = ROOT/"ci-windows"
    dest.mkdir()
    native = ROOT/"native"
    with tempfile.TemporaryDirectory() as folder:
        d = Path(folder)
        for name, data in host.resources().items():
            (d/name).write_bytes(data)
        # windres preprocesses app.rc in this isolated folder, not native/src.
        for asset in ("app.manifest", "version_gen.h"):
            shutil.copyfile(native/"src"/asset, d/asset)
        run("windres", "app.rc", "-O", "res", "-o", "app.res", cwd=d)
        with (d/"app.res").open("ab") as stream:
            stream.write((d/"icons.bin").read_bytes())
        run("windres", "-J", "res", "app.res", "-O", "coff", "-o", "app.o", cwd=d)
        exe = dest/"TeXline-v2.exe"
        # GCC 16 UCRT64 can emit an unresolved std::string move constructor
        # under -Os. Keep size optimisation and the normal C++ ABI (GCC 125359).
        run("g++", "-std=c++20", "-Os", "-fno-declone-ctor-dtor", "-s", "-static", "-ffunction-sections", "-fdata-sections",
            "-D_WIN32_WINNT=0x0A00", "-DWINVER=0x0A00", "-DNTDDI_VERSION=0x0A000005",
            "-DTEXLINE_WARM_DOCUMENT", "-I"+str(d), "-Isrc", "-Ivendor/webview2",
            *host.SOURCES, str(d/"app.o"), "-mwindows", "-municode",
            "-Wl,--gc-sections,--no-insert-timestamp", *host.LIBS.split(), "-lz", "-o", str(exe), cwd=native)
    shutil.copy2(native/"vendor/webview2/WebView2Loader.dll", dest)
    shutil.copytree(ROOT/"dist", dest/"dist")
    (dest/"native-build.json").write_text(json.dumps(dict(
        source=source["sha256"], exe=hashlib.sha256(exe.read_bytes()).hexdigest())),encoding="utf8")
    run(sys.executable, "-B", "tools/windows_release.py", "seal", dest, "ci-windows.json")
    pin = hashlib.sha256((ROOT/"ci-windows.json").read_bytes()).hexdigest()
    run(sys.executable, "-B", "tools/test_windows_release.py", dest, "ci-windows.json", pin)


if __name__=="__main__":
    main()
