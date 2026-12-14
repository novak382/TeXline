"""Build the Mac preview in a disposable copy of the shared web source."""
from pathlib import Path
import argparse
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APPLE = ROOT / "apple"


def run(cwd, *cmd):
    subprocess.run(cmd, cwd=cwd, check=True)


def build(work, output, tests):
    for name in ("index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"):
        shutil.copy2(ROOT / name, work)
    for name in ("src", "public"):
        shutil.copytree(ROOT / name, work / name)
    shutil.copytree(APPLE / "web/src", work / "src", dirs_exist_ok=True)
    mac = work / "apple"
    for name in ("macOS", "Shared", "tools", "sample"):
        shutil.copytree(APPLE / name, mac / name)
    shutil.copy2(APPLE / "project.yml", mac)
    run(work, "npm", "ci", "--registry=https://registry.npmjs.org", "--replace-registry-host=always", "--no-audit")
    run(work, "npm", "run", "build")
    shutil.copytree(work / "dist", mac / "Resources/dist")
    if tests:
        run(work, "node", "apple/tools/test_bridge.mjs")
        run(work, "python3", "apple/tools/test_agent.py")
        for mode in ("services", "sandbox"):
            run(work, "python3", "apple/tools/test_mac.py", mode)
    run(mac, "xcodegen", "generate")
    run(mac, "xcodebuild", "-quiet", "-project", "TeXlineApple.xcodeproj", "-scheme", "TeXlineMac",
        "-configuration", "Release", "-destination", "generic/platform=macOS", "-derivedDataPath", work / "DD",
        "-archivePath", work / "TeXline.xcarchive", "CODE_SIGNING_ALLOWED=NO", "archive")
    app = work / "TeXline.xcarchive/Products/Applications/TeXline.app"
    archs = subprocess.check_output(["lipo", "-archs", app / "Contents/MacOS/TeXline"], text=True)
    if set(archs.split()) != {"arm64", "x86_64"}:
        raise RuntimeError(f"Expected Universal binary, got {archs}")
    run(mac, "codesign", "--force", "--sign", "-", "--options", "runtime",
        "--entitlements", "macOS/TeXlineStore.entitlements", app)
    run(mac, "codesign", "--verify", "--strict", app)
    output.mkdir(parents=True, exist_ok=True)
    shutil.copytree(app, output / "TeXline.app")
    run(output, "codesign", "--verify", "--strict", "TeXline.app")
    print(output / "TeXline.app")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--test", action="store_true", help="Run isolated Mac tests with MacTeX")
    parser.add_argument("--output", type=Path, default=ROOT / "release/macOS")
    options = parser.parse_args()
    output = options.output.resolve()
    if (output / "TeXline.app").exists():
        parser.error("Choose a new --output directory to keep the previous build")
    with tempfile.TemporaryDirectory(prefix="texline-build-") as tmp:
        build(Path(tmp), output, options.test)
