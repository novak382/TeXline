"""Build an isolated hidden WebKit test application, or test native file/TeX services."""
import argparse
import os
from pathlib import Path
import plistlib
import platform
import shutil
import subprocess
import tempfile
import uuid

APPLE = Path(__file__).resolve().parents[1]
SAMPLE = APPLE / "sample"


def run(root, mode, cache=None):
    build = root / "source"
    for sub in ("Shared", "macOS", "tools"):
        shutil.copytree(APPLE / sub, build / sub)
    env = os.environ.copy()
    for name in ("home", "tmp"):
        (root / name).mkdir()
    env.update(HOME=str(root / "home"), CFFIXED_USER_HOME=str(root / "home"), TMPDIR=str(root / "tmp"))
    swift = ["xcrun", "swiftc", "-swift-version", "6", "-target", platform.machine() + "-apple-macosx14.0",
             "-module-cache-path", os.environ.get("SWIFT_MODULECACHE_PATH", str(root / "modules"))]
    if mode == "services":
        files = ["Shared/RpcProtocol.swift", "macOS/FileAndWatchService.swift", "macOS/TexEngineService.swift",
                 "tools/RemoteTests.swift", "iPadOS/RemoteRpcTransport.swift", "tools/MacServices.swift"]
        (build / "iPadOS").mkdir()
        shutil.copy2(APPLE / files[-2], build / files[-2])
        binary = root / "MacServices"
        subprocess.run(swift + files + ["-o", binary], cwd=build, check=True)
        subprocess.run([binary, SAMPLE], cwd=root, env=env, check=True, timeout=90)
        return
    app = root / "TeXlineSmoke.app"
    contents = app / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    shutil.copytree(APPLE / "Resources/macOS/dist", contents / "Resources/dist")
    shutil.copytree(APPLE / "companion", contents / "Resources/companion")
    shutil.copytree(SAMPLE, root / "TeXline 测试 + 1")
    main = root / "TeXline 测试 + 1/main.tex"
    main.write_text(main.read_text().replace(r"\end{document}",
                    "\\newpage Second page\\newpage Third page\n\\end{document}"))
    with (contents / "Info.plist").open("wb") as stream:
        plistlib.dump(dict(CFBundleIdentifier="dev.texline.smoke." + uuid.uuid4().hex,
                           CFBundleName="TeXlineSmoke", CFBundlePackageType="APPL",
                           CFBundleExecutable="TeXlineSmoke", LSUIElement=True, LSMinimumSystemVersion="14.0"), stream)
    files = sorted(build.glob("Shared/*.swift")) + sorted(build.glob("macOS/*.swift"))
    binary = contents / "MacOS/TeXlineSmoke"
    if mode == "sandbox":
        shutil.copytree(main.parent, contents / "Resources/Sample")
        swift += ["-D", "TEXLINE_STORE"]
    if mode == "direct":
        from direct_runtime import install
        swift += ["-D", "TEXLINE_DIRECT"]
        install(contents, cache)
    subprocess.run(swift + ["-D", "TEXLINE_SMOKE", *files, "tools/MacSmoke.swift", "-o", binary],
                   cwd=build, check=True)
    if mode == "sandbox":
        subprocess.run(["codesign", "--force", "--sign", "-", "--entitlements", build / "macOS/TeXlineStore.entitlements", app], check=True)
        subprocess.run(["codesign", "--verify", "--strict", app], check=True)
    if mode == "direct":
        from direct_runtime import sign
        sign(app, entitlements=build / "macOS/TeXlineMac.entitlements")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    if mode == "bundle":
        print(app)
        return
    try:
        subprocess.run([binary], cwd=root, env=env, check=True, timeout=150)
    finally:
        if (root / "smoke.log").exists():
            print((root / "smoke.log").read_text())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["services", "smoke", "sandbox", "direct", "bundle"], default="services", nargs="?")
    parser.add_argument("--runtime-cache", type=Path)
    args = parser.parse_args()
    if args.mode == "direct" and not args.runtime_cache:
        parser.error("direct requires --runtime-cache")
    if args.mode == "bundle":
        run(Path(tempfile.mkdtemp(prefix="texline-webkit-")), args.mode)
    else:
        with tempfile.TemporaryDirectory(prefix="texline-mac-") as directory:
            run(Path(directory).resolve(), args.mode, args.runtime_cache)
