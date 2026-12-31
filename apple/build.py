"""Build the Mac preview in a disposable copy of the shared web source."""
from pathlib import Path
import argparse
import json
import plistlib
from tools.direct_runtime import sign
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APPLE = ROOT / "apple"


def run(cwd, *cmd):
    subprocess.run(cmd, cwd=cwd, check=True)


def build(work, output, tests, direct, identity, arch):
    # Vite hashes the full shared input list, including the Reader entry.
    # Derive the disposable tree from the same manifest to prevent drift.
    inputs = json.loads(subprocess.check_output(["node", "tools/build_identity.mjs"], cwd=ROOT))
    for name in ["LICENSE", *inputs["files"]]:
        target = work / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, target)
    mac = work / "apple"
    for name in ("Config", "macOS", "Shared", "tools", "sample", "iPadOS"):
        shutil.copytree(APPLE / name, mac / name)
    shutil.copy2(APPLE / "project.yml", mac)
    run(work, "npm", "ci", "--registry=https://registry.npmjs.org", "--replace-registry-host=always", "--no-audit")
    run(work, "npm", "run", "build")
    run(work, "python3", "apple/tools/sync_dist_to_apple.py")
    if tests:
        run(work, "node", "apple/tools/test_bridge.mjs")
        run(work, "python3", "apple/tools/test_agent.py")
        for mode in ("services", "sandbox"):
            run(work, "python3", "apple/tools/test_mac.py", mode)
    run(mac, "xcodegen", "generate")
    archsWanted = "arm64 x86_64" if arch == "universal" else arch
    run(mac, "xcodebuild", "ARCHS=" + archsWanted, "ONLY_ACTIVE_ARCH=NO", "-quiet", "-project", "TeXlineApple.xcodeproj", "-scheme", "TeXlineMacDirect" if direct else "TeXlineMac",
        "-configuration", "DirectRelease" if direct else "Release", "-destination", "generic/platform=macOS", "-derivedDataPath", work / "DD",
        "-archivePath", work / "TeXline.xcarchive", "CODE_SIGNING_ALLOWED=NO", "archive")
    app = work / "TeXline.xcarchive/Products/Applications/TeXline.app"
    archs = subprocess.check_output(["lipo", "-archs", app / "Contents/MacOS/TeXline"], text=True)
    if set(archs.split()) != set(archsWanted.split()):
        raise RuntimeError(f"Expected {arch} binary, got {archs}")
    contents = app / "Contents"
    resources = contents / "Resources"
    if (resources / "LICENSE").read_bytes() != (ROOT / "LICENSE").read_bytes():
        raise ValueError("Missing license")
    dist = resources / "dist"
    if not (dist / "index.html").is_file() or any(not any((dist / d).glob("*")) for d in ("pdfjs/cmaps", "pdfjs/standard_fonts")):
        raise ValueError("Missing offline resources")
    for pattern in ("*.mp4", "*_poster.webp", "*.ttf", "*.woff"):
        if any(f.parent != dist / "pdfjs/standard_fonts" or pattern != "*.ttf" for f in dist.rglob(pattern)):
            raise ValueError("Legacy media or fonts: " + pattern)
    if (resources / "Node-LICENSE.txt").exists() or (contents / "Helpers/TeXlineRuntime").exists() or (resources / "companion").exists():
        raise ValueError("Legacy companion payload in Mac archive")
    ent = mac / "macOS" / ("TeXlineMac.entitlements" if direct else "TeXlineStore.entitlements")
    sign(app, identity, ent)
    signed = subprocess.check_output(["codesign", "-d", "--entitlements", ":-", app])
    if plistlib.loads(signed) != plistlib.loads(ent.read_bytes()):
        raise ValueError("Unexpected signed entitlements")
    output.mkdir(parents=True, exist_ok=True)
    shutil.copytree(app, output / "TeXline.app")
    run(output, "codesign", "--verify", "--deep", "--strict", "--all-architectures", "TeXline.app")
    print(output / "TeXline.app")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--test", action="store_true", help="Run isolated Mac tests with MacTeX")
    parser.add_argument("--output", type=Path, default=ROOT / "release/macOS")
    parser.add_argument("--direct", action="store_true", help="Build the DirectRelease configuration")
    parser.add_argument("--identity", default="-", help="Developer ID Application signing identity for direct builds")
    parser.add_argument("--arch", choices=("arm64", "x86_64", "universal"), default="arm64")
    options = parser.parse_args()
    if options.identity != "-" and (not options.direct or not options.identity.startswith("Developer ID Application:")):
        parser.error("Use a Developer ID Application identity for direct builds only")
    output = options.output.resolve()
    if (output / "TeXline.app").exists():
        parser.error("Choose a new --output directory to keep the previous build")
    with tempfile.TemporaryDirectory(prefix="texline-build-") as tmp:
        build(Path(tmp), output, options.test, options.direct, options.identity, options.arch)
