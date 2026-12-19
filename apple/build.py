"""Build the Mac preview in a disposable copy of the shared web source."""
from pathlib import Path
import argparse
import plistlib
from tools.direct_runtime import sign
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APPLE = ROOT / "apple"


def run(cwd, *cmd):
    subprocess.run(cmd, cwd=cwd, check=True)


def build(work, output, tests, direct, identity):
    for name in ("LICENSE", "index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"):
        shutil.copy2(ROOT / name, work)
    for name in ("src", "public"):
        shutil.copytree(ROOT / name, work / name)
    mac = work / "apple"
    for name in ("macOS", "Shared", "tools", "sample", "iPadOS"):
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
    run(mac, "xcodebuild", "-quiet", "-project", "TeXlineApple.xcodeproj", "-scheme", "TeXlineMacDirect" if direct else "TeXlineMac",
        "-configuration", "DirectRelease" if direct else "Release", "-destination", "generic/platform=macOS", "-derivedDataPath", work / "DD",
        "-archivePath", work / "TeXline.xcarchive", "CODE_SIGNING_ALLOWED=NO", "archive")
    app = work / "TeXline.xcarchive/Products/Applications/TeXline.app"
    archs = subprocess.check_output(["lipo", "-archs", app / "Contents/MacOS/TeXline"], text=True)
    if set(archs.split()) != {"arm64", "x86_64"}:
        raise RuntimeError(f"Expected Universal binary, got {archs}")
    contents = app / "Contents"
    resources = contents / "Resources"
    if (resources / "LICENSE").read_bytes() != (ROOT / "LICENSE").read_bytes():
        raise ValueError("Missing license")
    guides = resources / "dist/onboarding"
    for ext in ("*.mp4", "*_poster.webp"):
        if len(list(guides.glob(ext))) != 12:
            raise ValueError("Missing bilingual guides")
    if (contents / "Helpers/TeXlineRuntime").exists() or (resources / "companion").exists():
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
    options = parser.parse_args()
    if options.identity != "-" and (not options.direct or not options.identity.startswith("Developer ID Application:")):
        parser.error("Use a Developer ID Application identity for direct builds only")
    output = options.output.resolve()
    if (output / "TeXline.app").exists():
        parser.error("Choose a new --output directory to keep the previous build")
    with tempfile.TemporaryDirectory(prefix="texline-build-") as tmp:
        build(Path(tmp), output, options.test, options.direct, options.identity)
