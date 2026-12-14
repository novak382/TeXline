"""Build both unsigned Apple targets in a disposable copy on a Mac."""

from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


APPLE = Path(__file__).resolve().parents[1]


def main() -> int:
    if sys.platform != "darwin":
        print("Requires macOS with Xcode and XcodeGen")
        return 1
    for tool in ("swiftc", "xcodegen", "xcodebuild"):
        if not shutil.which(tool):
            print(f"Missing {tool}")
            return 1
    if not (APPLE / "Resources/dist/index.html").is_file():
        print("Run npm run build and python3 apple/tools/sync_dist_to_apple.py first")
        return 1
    with tempfile.TemporaryDirectory(prefix="texline-check-") as tmp:
        root = Path(tmp)
        for folder in ("Shared", "macOS", "iPadOS", "Resources", "companion"):
            shutil.copytree(APPLE / folder, root / folder)
        shutil.copy2(APPLE / "project.yml", root)

        def run(*args: str) -> None:
            subprocess.run(args, cwd=root, check=True)

        (root / "main.swift").write_text(r'''
import Foundation
let message = JSONValue.parse(string: #"{"id":1,"page":0,"flag":true,"huge":1e80}"#)!
precondition(message["id"]?.intValue == 1 && message["page"]?.intValue == 0)
precondition(message["flag"]?.boolValue == true && message["huge"]?.intValue == nil)
precondition(JSONValue.parse(string: message.toJSONString()) == message)
''', encoding="utf-8")
        run("swiftc", "-swift-version", "6", "Shared/RpcProtocol.swift", "main.swift", "-o", "probe")
        run("./probe")
        run("xcodegen", "generate")
        for scheme, destination in (
            ("TeXlineMac", "generic/platform=macOS"),
            ("TeXlineiPad", "generic/platform=iOS Simulator"),
        ):
            run("xcodebuild", "-project", "TeXlineApple.xcodeproj", "-scheme", scheme,
                "-destination", destination, "-derivedDataPath", scheme,
                "-configuration", "Debug", "CODE_SIGNING_ALLOWED=NO", "build")
            products = root / scheme / "Build/Products"
            indexes = list(products.glob("Debug*/*.app/**/dist/index.html"))
            if len(indexes) != 1:
                raise RuntimeError(f"{scheme} expected one bundled dist/index.html, got {indexes}")
            dist = indexes[0].parent
            for asset in (root / "Resources/dist").rglob("*"):
                if asset.is_file() and not (dist / asset.relative_to(root / "Resources/dist")).is_file():
                    raise RuntimeError(f"{scheme} missing bundled asset {asset}")
            print(f"PASS: {scheme} unsigned build and bundled resources")
    return 0


if __name__ == "__main__":
    sys.exit(main())
