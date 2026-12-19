"""Create isolated Apple Release archives. Signed export is local only. Never uploads."""
import argparse
import filecmp
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

APPLE = Path(__file__).resolve().parents[1]
TARGETS = (("TeXlineMac", "macOS", "dev.texline.macos"), ("TeXlineiPad", "iOS", "dev.texline.ipados"))
parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path, help="New directory for archives")
parser.add_argument("--team", help="Sign and export using installed identities and profiles")
parser.add_argument("--build", type=int, help="Override both build numbers, default to each target in project.yml")
args = parser.parse_args()
if args.team and not re.fullmatch("[A-Z0-9]{10}",args.team):
    parser.error("Invalid team identifier")
if args.build is not None and args.build < 1:
    parser.error("Build number must be positive")
output = args.output.resolve()
if output.exists():
    parser.error("Choose a new output directory")
source = APPLE / "Resources/dist"
def verify_dist(dest, mac=False):
    def manifest(folder):
        return {p.relative_to(folder) for p in folder.rglob("*") if p.is_file() and p.name != ".DS_Store"}
    paths = manifest(source)
    if Path("index.html") not in paths or paths != manifest(dest):
        raise RuntimeError(f"Missing or stale bundle assets in {dest}")
    for path in paths:
        expected = APPLE/"macOS/Onboarding"/path.name if mac and path.parent == Path("onboarding") else source/path
        if not filecmp.cmp(expected, dest/path, shallow=False):
            raise RuntimeError(f"Stale {path}")
    return len(paths)

verify_dist(APPLE.parent/"dist")
output.mkdir(parents=True)
with tempfile.TemporaryDirectory(prefix="texline-archive-") as tmp:
    work = Path(tmp)
    for name in ("macOS","iPadOS","Shared","Resources","companion"):
        shutil.copytree(APPLE/name,work/name)
    shutil.copy2(APPLE/"project.yml",work)
    def run(*cmd):
        subprocess.run(cmd,cwd=work,check=True)
    run("xcodegen","generate")
    for scheme,platform,identifier in TARGETS:
        archive = output/(scheme+".xcarchive")
        settings = ["DEVELOPMENT_TEAM="+args.team] if args.team else ["CODE_SIGNING_ALLOWED=NO"]
        run("xcodebuild","-quiet","-project","TeXlineApple.xcodeproj","-scheme",scheme,"-configuration","Release",
            "-destination","generic/platform="+platform,"-derivedDataPath",work/"DD","-archivePath",archive,
            *(["CURRENT_PROJECT_VERSION="+str(args.build)] if args.build else []),*settings,"archive")
        app, = (archive/"Products/Applications").glob("*.app")
        mac = platform == "macOS"
        base = app/"Contents" if mac else app
        res = base/"Resources" if mac else app
        info = plistlib.loads((base/"Info.plist").read_bytes())
        if info["CFBundleIdentifier"] != identifier or not str(info.get("CFBundleVersion","")).isdigit() or (args.build and int(info["CFBundleVersion"]) != args.build):
            raise RuntimeError("Unexpected identifier or build")
        if info.get("ITSAppUsesNonExemptEncryption") is not False:
            raise RuntimeError("Missing ITSAppUsesNonExemptEncryption = false declaration")
        if not filecmp.cmp(APPLE.parent/"LICENSE", res/"LICENSE", shallow=False):
            raise RuntimeError("Missing or stale research license")
        if mac and (base/"Helpers/TeXlineRuntime").exists():
            raise RuntimeError("Direct runtime in Store build")
        if not (res/"Assets.car").is_file() or not (res/"ThirdPartyNotices.txt").is_file():
            raise RuntimeError("Missing icon catalog or third-party notices")
        if mac:
            if not (res/"AppIcon.icns").is_file() or not info.get("LSApplicationCategoryType"):
                raise RuntimeError("Missing Mac icon or category")
        elif (info.get("UIDeviceFamily") != [1, 2] or not info.get("CFBundleIcons")
              or not info.get("CFBundleIcons~ipad")):
            raise RuntimeError("Expected both iPhone and iPad device families and icons")
        privacy = plistlib.loads((res/"PrivacyInfo.xcprivacy").read_bytes())
        if privacy.get("NSPrivacyTracking") is not False:
            raise RuntimeError("Unexpected tracking declaration")
        executable = (base/"MacOS" if mac else base)/info["CFBundleExecutable"]
        arches = subprocess.check_output(["lipo","-archs",executable], text=True).strip()
        if "arm64" not in arches or (mac and "x86_64" not in arches):
            raise RuntimeError("Unexpected architectures: "+arches)
        print("PASS",scheme,info["CFBundleShortVersionString"],info["CFBundleVersion"],arches,verify_dist(res/"dist", mac),"assets",flush=True)
        if args.team:
            run("codesign","--verify","--strict","--deep",app)
            if mac:
                ent = plistlib.loads(subprocess.check_output(["codesign","-d","--entitlements",":-",app]))
                if not ent.get("com.apple.security.app-sandbox"):
                    raise RuntimeError("Mac archive missing sandbox")
            opts = work/"ExportOptions.plist"
            opts.write_bytes(plistlib.dumps(dict(method="app-store-connect",destination="export",
                signingStyle="automatic",teamID=args.team,manageAppVersionAndBuildNumber=False)))
            run("xcodebuild","-exportArchive","-archivePath",archive,"-exportPath",output/scheme,"-exportOptionsPlist",opts)
print("Signed local export" if args.team else "UNSIGNED archives only. Not suitable for upload.")
