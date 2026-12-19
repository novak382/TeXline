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

def expected_arches(arch):
    if arch == "universal":
        return {"arm64", "x86_64"}
    return {arch}


def verify(app, arch="arm64"):
    run("codesign", "--verify", "--deep", "--strict", "--all-architectures", app)
    want = expected_arches(arch)
    exes = ["MacOS/TeXline"]
    if (app / "Contents/Helpers/TeXlineRuntime").exists():
        exes.append("Helpers/TeXlineRuntime")
    for exe in exes:
        arches = subprocess.check_output(["lipo", "-archs", app / "Contents" / exe], text=True)
        if set(arches.split()) != want:
            raise ValueError(f"Expected {sorted(want)} executable for {exe}, got {arches.strip()}")
    rights = plistlib.loads(subprocess.check_output(["codesign", "-d", "--entitlements", ":-", app]))
    if rights != {"com.apple.security.app-sandbox": False}:
        raise ValueError("Expected DirectRelease entitlements")


def thin_app_if_needed(copy, arch):
    if arch == "universal":
        return
    exes = [copy / "Contents/MacOS/TeXline"]
    runtime = copy / "Contents/Helpers/TeXlineRuntime"
    if runtime.exists():
        exes.append(runtime)
    for exe in exes:
        arches = set(subprocess.check_output(["lipo", "-archs", exe], text=True).split())
        if arches == {arch}:
            continue
        if arch not in arches:
            raise ValueError(f"Requested arch {arch} missing from {exe} ({sorted(arches)})")
        thinned = exe.with_suffix(".thin")
        run("lipo", "-thin", arch, exe, "-output", thinned)
        thinned.replace(exe)
    # Re-apply ad-hoc signature when thinning unsigned/preview builds; Developer ID builds must be pre-signed per arch.
    run("codesign", "--force", "--deep", "--sign", "-", copy)

def pack(app, target):
    run("ditto", "-c", "-k", "--keepParent", app, target)

def notarize(item, profile):
    run("xcrun", "notarytool", "submit", item, "--keychain-profile", profile, "--wait")

def staple(item):
    run("xcrun", "stapler", "staple", item)
    run("xcrun", "stapler", "validate", item)

def package(app, out, identity, profile, arch="arm64"):
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    arch_suffix = "" if arch == "universal" else f"-{arch}"
    name = "TeXline-" + info["CFBundleShortVersionString"] + "-macOS-" + info["CFBundleVersion"] + arch_suffix
    if not identity:
        name += "-Preview"
    out.mkdir(parents=True, exist_ok=False)
    dmg = out / (name + ".dmg")
    positions = {"TeXline.app": (176, 202), "Applications": (544, 202)}
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        copy = root / "TeXline.app"
        run("ditto", app, copy)
        if not identity:
            thin_app_if_needed(copy, arch)
        verify(copy, arch)
        if identity:
            items = [copy]
            if (copy / "Contents/Helpers/TeXlineRuntime").exists():
                items.insert(0, copy / "Contents/Helpers/TeXlineRuntime")
            for item in items:
                result = subprocess.check_output(["codesign", "-dvv", item], stderr=subprocess.STDOUT, text=True)
                if "Authority=" + identity + "\n" not in result or "Timestamp=" not in result or "runtime" not in result:
                    raise ValueError("Rebuild with the specified Developer ID and timestamp")
            pack(copy, root / "submit.zip")
            notarize(root / "submit.zip", profile)
            staple(copy)
            run("spctl", "--assess", "--type", "execute", copy)
        verify(copy, arch)
        pack(copy, out / (name + ".zip"))
        run("xcrun", "swift", Path(__file__).with_name("InstallerArt.swift"), root, copy)
        (root / "Installer-Preview.png").rename(out / "Installer-Preview.png")
        build_dmg(str(dmg), "TeXline", settings={
            "files": [str(copy)], "symlinks": {"Applications": "/Applications"},
            "icon_locations": positions,
            "background": str(root / "install.png"), "icon": str(copy / "Contents/Resources/AppIcon.icns"),
            "window_rect": ((180, 130), (720, 440)), "icon_size": 112, "text_size": 14,
            "default_view": "icon-view", "format": "ULMO", "filesystem": "HFS+",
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
            verify(installed, arch)
            run("diff", "-qr", copy, installed)
            run("ditto", "-x", "-k", out / (name + ".zip"), root / "unzipped")
            run("diff", "-qr", installed, root / "unzipped/TeXline.app")
            if identity:
                run("xcrun", "stapler", "validate", installed)
                run("spctl", "--assess", "--type", "execute", installed)
        finally:
            run("hdiutil", "detach", "-quiet", volume)
    print(f"PASS Finder layout, Applications link, copied app, ZIP and {arch} ULMO DMG signatures")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--arch", choices=("arm64", "x86_64", "universal"), default="arm64")
    parser.add_argument("--identity")
    parser.add_argument("--profile", help="Keychain profile for an authorized submission only")
    args = parser.parse_args()
    if bool(args.identity) != bool(args.profile):
        parser.error("Provide both identity and profile for notarization, or neither for a preview")
    if args.identity and not args.identity.startswith("Developer ID Application:"):
        parser.error("Requires Developer ID Application")
    package(args.app.resolve(), args.out.resolve(), args.identity, args.profile, args.arch)
