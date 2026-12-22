"""Restore the pinned WebView2 SDK from NuGet, or verify a local .nupkg."""
import argparse
import hashlib
import io
from pathlib import Path
import urllib.request
import zipfile

VERSION = "1.0.4370.26"
SHA256 = "1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4"
URL = (f"https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{VERSION}/"
       f"microsoft.web.webview2.{VERSION}.nupkg")
DEST = Path(__file__).resolve().parents[1] / "native/vendor/webview2"
FILES = ("build/native/include/WebView2.h",
         "build/native/include/WebView2EnvironmentOptions.h",
         "build/native/x64/WebView2Loader.dll", "LICENSE.txt")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", nargs="?", type=Path)
    args = parser.parse_args()
    if args.package:
        data = args.package.read_bytes()
    else:
        with urllib.request.urlopen(URL, timeout=90) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise SystemExit("Unexpected WebView2 package SHA-256. Nothing was written.")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files = {DEST / Path(key).name: archive.read(key) for key in FILES}
    DEST.mkdir(parents=True, exist_ok=True)
    for file, content in files.items():
        if file.exists() and file.read_bytes() != content:
            raise SystemExit(f"Back up or move the existing {file} before restoring.")
    for file, content in files.items():
        if not file.exists():
            file.write_bytes(content)
    print(f"Verified WebView2 {VERSION}. See {DEST / 'LICENSE.txt'}")


if __name__ == "__main__":
    main()
