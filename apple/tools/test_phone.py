"""Run the native reader in a disposable iPhone with its own data, Keychain and loopback host."""
from pathlib import Path
import argparse, contextlib, os, platform, shutil, subprocess, tempfile, time, uuid

APPLE = Path(__file__).resolve().parents[1]
BUNDLE = "dev.texline.smoke.phone"
parser = argparse.ArgumentParser()
parser.add_argument("--runtime", default="com.apple.CoreSimulator.SimRuntime.iOS-18-1")
parser.add_argument("--device", default="com.apple.CoreSimulator.SimDeviceType.iPhone-14-Pro-Max")
parser.add_argument("--screenshots", type=Path)
args = parser.parse_args()

def sim(*cmd):
    return subprocess.check_output(["xcrun", "simctl", *cmd], text=True, timeout=360 if cmd[0]=="bootstatus" else 150).strip()

def wait(predicate, label):
    stop = time.monotonic() + 65
    while not predicate():
        if time.monotonic() > stop:
            raise RuntimeError("Timed out at " + label)
        time.sleep(.2)

with tempfile.TemporaryDirectory(prefix="phone-check-") as directory:
    root = Path(directory)
    for folder in ("macOS", "iPadOS", "Shared", "Config", "Resources", "companion"):
        shutil.copytree(APPLE / folder, root / folder)
    (root / "project.yml").write_text((APPLE / "project.yml").read_text().replace("dev.texline.ipados", BUNDLE))
    shutil.copy2(APPLE / "tools/PhoneSmoke.swift", root / "iPadOS")
    src = root / "iPadOS/PhoneLibrary.swift"
    anchor = ".task(id: transport.connectionState)"
    assert src.read_text().count(anchor) == 1
    src.write_text(src.read_text().replace(anchor,
        ".task { await PhoneSmoke.run(library, feed, transport, $reading, $pairing) }\n        " + anchor))
    subprocess.run(["xcodegen", "generate"], cwd=root, check=True)
    subprocess.run(["xcodebuild", "-quiet", "-project", "TeXlineApple.xcodeproj", "-scheme", "TeXlineiPad",
        "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", "DD", "-configuration", "Debug",
        "ARCHS=" + platform.machine(), "CODE_SIGN_IDENTITY=-", "build"], cwd=root, check=True)
    sample = root / "Files + 中文"
    sample.mkdir()
    source = sample / "main.tex"
    source.write_text("isolated source")
    (root / "host.mjs").write_text("""
import {createCompanionServer} from './companion/server.mjs';
import fs from 'node:fs';
const server = createCompanionServer({port:0,distDir:'Resources/dist',root:'Files + 中文',initialFile:'main.tex'});
const {host,port,token}=await server.start();
fs.writeFileSync('link','texline://pair?'+new URLSearchParams({host,port,token}),{mode:0o600});
process.on('SIGTERM',async()=>{await server.stop();process.exit(0)});
""")
    tex = (APPLE / "sample/cycle.tex").read_text()
    tex = tex.replace(r"\begin{document}", "\\usepackage[hidelinks]{hyperref}\n\\begin{document}")
    for title in ("Fourier modes", "The six-cycle"):
        tex = tex.replace(r"\section{" + title, r"\newpage\section{" + title)
    for name in ("first", "second"):
        (root / (name + ".tex")).write_text(tex.replace("Fourier modes", "Revised modes") if name == "second" else tex)
        for _ in range(2):
            subprocess.run(["pdflatex", "-no-shell-escape", "-interaction=batchmode", "-halt-on-error", name+".tex"],
                           cwd=root, check=True)
    device = sim("create", "TeXline-" + uuid.uuid4().hex, args.device, args.runtime)
    try:
        sim("boot", device)
        sim("bootstatus", device, "-b")
        sim("ui", device, "appearance", "light")
        sim("install", device, root / "DD/Build/Products/Debug-iphonesimulator/TeXline Remote.app")
        docs = Path(sim("get_app_container", device, BUNDLE, "data")) / "Documents"
        shutil.copyfile(root / "first.pdf", docs / "Graph theory.pdf")
        shutil.copyfile(root / "second.pdf", docs / "second.pdf")
        status = docs / "result"

        def expect(label):
            wait(lambda: status.exists() and status.read_text().startswith((label, "FAIL")), label)
            assert status.read_text() == label, status.read_text()

        def shot(label):
            expect(label)
            if args.screenshots:
                args.screenshots.mkdir(exist_ok=True, parents=True)
                sim("io", device, "screenshot", args.screenshots.resolve() / (label + ".png"))
            (docs/label).touch()
            print(label, flush=True)

        sim("launch", device, BUNDLE)
        for label in ["Welcome", "Pair", "Reader", "Search", "Bookmark"]:
            shot(label)
        expect("Shelf")
        shutil.copyfile(docs / "Graph theory.pdf", sample / "main.pdf")
        with subprocess.Popen(["node", "host.mjs"], cwd=root) as server:
            try:
                wait(lambda: (root / "link").exists(), "host")
                shutil.copy2(root / "link", docs)
                shot("Shelf")
                shot("Connected")
                expect("Replace")
                shutil.copyfile(docs / "second.pdf", sample / "next.pdf")
                os.replace(sample / "next.pdf", sample / "main.pdf")
                expect("PASS")
                assert source.read_text() == "isolated source"
                assert (sample / "main.pdf").read_bytes() == (docs / "second.pdf").read_bytes()
                assert not (sample / "TeXline Reviews").exists()
            finally:
                server.terminate()
        print("PASS local import, search, outline, bookmarks, highlight, note edit/delete, exported copy, QR payload, authenticated pairing, PDF replacement and version isolation")
        sim("terminate",device,BUNDLE)
        sim("ui",device,"appearance","dark")
        sim("launch",device,BUNDLE)
        shot("Reopened")
        expect("PASS restart")
        print("PASS offline restart, marks, bookmarks and page restoration")
    finally:
        with contextlib.suppress(subprocess.CalledProcessError):
            sim("shutdown",device)
        sim("delete",device)
