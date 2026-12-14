"""Create a fresh direct installer. Requires dmgbuild==1.6.5 on macOS."""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
from dmgbuild import build_dmg
from ds_store import DSStore

def run(*args):
    subprocess.run(args, check=True)

def verify(app):
    run("codesign", "--verify", "--deep", "--strict", "--all-architectures", app)
    for exe in ("MacOS/TeXline", "Helpers/TeXlineRuntime"):
        arches = subprocess.check_output(["lipo", "-archs", app / "Contents" / exe], text=True)
        if set(arches.split()) != {"arm64", "x86_64"}:
            raise ValueError("Not a Universal executable")
    rights = plistlib.loads(subprocess.check_output(["codesign", "-d", "--entitlements", ":-", app]))
    if rights != {"com.apple.security.app-sandbox": False}:
        raise ValueError("Expected DirectRelease entitlements")

def pack(app, target):
    run("ditto", "-c", "-k", "--keepParent", app, target)

def notarize(item, profile):
    run("xcrun", "notarytool", "submit", item, "--keychain-profile", profile, "--wait")

def staple(item):
    run("xcrun", "stapler", "staple", item)
    run("xcrun", "stapler", "validate", item)

def package(app, out, identity, profile):
    verify(app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    name = "TeXline-" + info["CFBundleShortVersionString"] + "-macOS-" + info["CFBundleVersion"]
    if not identity:
        name += "-Preview"
    out.mkdir(parents=True, exist_ok=False)
    dmg = out / (name + ".dmg")
    positions = {"TeXline.app": (176, 202), "Applications": (544, 202)}
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        copy = root / "TeXline.app"
        run("ditto", app, copy)
        if identity:
            for item in [copy / "Contents/Helpers/TeXlineRuntime", copy]:
                result = subprocess.check_output(["codesign", "-dvv", item], stderr=subprocess.STDOUT, text=True)
                if "Authority=" + identity + "\n" not in result or "Timestamp=" not in result or "runtime" not in result:
                    raise ValueError("Rebuild with the specified Developer ID and timestamp")
            pack(copy, root / "submit.zip")
            notarize(root / "submit.zip", profile)
            staple(copy)
            run("spctl", "--assess", "--type", "execute", copy)
        verify(copy)
        pack(copy, out / (name + ".zip"))
        run("xcrun", "swift", Path(__file__).with_name("InstallerArt.swift"), root, copy)
        (root / "Installer-Preview.png").rename(out / "Installer-Preview.png")
        build_dmg(str(dmg), "TeXline", settings={
            "files": [str(copy)], "symlinks": {"Applications": "/Applications"},
            "icon_locations": positions,
            "background": str(root / "install.png"), "icon": str(copy / "Contents/Resources/AppIcon.icns"),
            "window_rect": ((180, 130), (720, 440)), "icon_size": 112, "text_size": 14,
            "default_view": "icon-view", "format": "UDZO", "filesystem": "HFS+",
        })
        if identity:
            run("codesign", "--timestamp", "--sign", identity, dmg)
            notarize(dmg, profile)
            staple(dmg)
            run("spctl", "--assess", "--type", "open", "--context", "context:primary-signature", dmg)
        run("hdiutil", "verify", dmg)
        volume = root / "volume"
        run("hdiutil", "attach", "-quiet", "-nobrowse", "-noautoopen", "-readonly", "-mountpoint", volume, dmg)
        try:
            if os.readlink(volume / "Applications") != "/Applications":
                raise ValueError("Bad Applications link")
            with DSStore.open(str(volume / ".DS_Store"), "r") as db:
                for file, pos in positions.items():
                    if tuple(db[file]["Iloc"]) != pos:
                        raise ValueError("Incorrect icon positions")
                view = db["."]["icvp"]
                if view["iconSize"] != 112 or not view.get("backgroundImageAlias"):
                    raise ValueError("Incorrect Finder view")
            installed = root / "Applications/TeXline.app"
            run("ditto", volume / "TeXline.app", installed)
            verify(installed)
            run("diff", "-qr", copy, installed)
            run("ditto", "-x", "-k", out / (name + ".zip"), root / "unzipped")
            run("diff", "-qr", installed, root / "unzipped/TeXline.app")
            if identity:
                run("xcrun", "stapler", "validate", installed)
                run("spctl", "--assess", "--type", "execute", installed)
        finally:
            run("hdiutil", "detach", "-quiet", volume)
    print("PASS Finder layout, Applications link, copied app, ZIP and universal signatures")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--identity")
    parser.add_argument("--profile", help="Keychain profile for an authorized submission only")
    args = parser.parse_args()
    if bool(args.identity) != bool(args.profile):
        parser.error("Provide both identity and profile for notarization, or neither for a preview")
    if args.identity and not args.identity.startswith("Developer ID Application:"):
        parser.error("Requires Developer ID Application")
    package(args.app.resolve(), args.out.resolve(), args.identity, args.profile)
