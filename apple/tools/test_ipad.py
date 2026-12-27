"""Launch a unique headless iPad and an isolated loopback Companion. No personal Keychain."""
from pathlib import Path
import argparse, os, signal, shutil, subprocess, tempfile, time, uuid, platform

APPLE = Path(__file__).resolve().parents[1]
BUNDLE = "dev.texline.smoke.ipad"
parser = argparse.ArgumentParser()
parser.add_argument("--runtime", default="com.apple.CoreSimulator.SimRuntime.iOS-18-1")
parser.add_argument("--device", default="com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB")
parser.add_argument("--screenshot", type=Path)
parser.add_argument("--native", type=Path, help="NativeFixture executable for loopback tests")
args = parser.parse_args()
server_command = [args.native.resolve(), "Remote + 测试/cycle.tex"] if args.native else ["node","test.mjs"]

def sim(*cmd):
    return subprocess.check_output(["xcrun","simctl",*cmd], text=True, timeout=360 if cmd[0]=="bootstatus" else 150).strip()

def edit(file, old, new):
    text = file.read_text()
    assert text.count(old) == 1
    file.write_text(text.replace(old, new))

def wait(predicate, seconds=60):
    stop = time.monotonic()+seconds
    while not predicate():
        if time.monotonic() > stop:
            raise RuntimeError("iPad timed out")
        time.sleep(.25)

with tempfile.TemporaryDirectory(prefix="pad-check-") as directory:
    root = Path(directory)
    for folder in ("macOS", "iPadOS", "Shared", "Config", "Resources", "companion"):
        shutil.copytree(APPLE / folder, root / folder)
    shutil.copy2(APPLE / "project.yml", root)
    shutil.copy2(APPLE / "tools/iPadSmoke.swift", root / "iPadOS")
    edit(root / "project.yml", "dev.texline.ipados", BUNDLE)
    edit(root / "iPadOS/TeXlineiPadApp.swift","transport = RemoteRpcTransport()", "transport = PadSmoke.transport()")
    edit(root / "iPadOS/iPadWorkspaceView.swift","wv.load(URLRequest(url: url))",
         "wv.load(URLRequest(url: url))\n            Task { @MainActor in await PadSmoke.run(wv, transport: transport) }")
    edit(root / "iPadOS/ReviewView.swift", ".interactiveDismissDisabled()", """.interactiveDismissDisabled()
        .onAppear { PadSmoke.pending = review; PadSmoke.close = finish }""")
    edit(root/"iPadOS/iPadWorkspaceView.swift", "if !library.papers.isEmpty { libraryVisible = true }",
         "Task { await PadSmoke.cold(library, review: $review, transport: transport) }")
    sample = root / "Remote + 测试"
    sample.mkdir()
    shutil.copyfile(APPLE / "sample/cycle.tex", sample / "cycle.tex")
    subprocess.run(["xcodegen","generate"],cwd=root,check=True)
    subprocess.run(["xcodebuild","-quiet","-project","TeXlineApple.xcodeproj","-scheme","TeXlineiPad",
                    "-destination","generic/platform=iOS Simulator","-derivedDataPath","DD","-configuration","Debug",
                    "ARCHS="+platform.machine(),"CODE_SIGNING_ALLOWED=YES","CODE_SIGN_IDENTITY=-","CODE_SIGNING_REQUIRED=YES","build"],cwd=root,check=True)
    (root/"test.mjs").write_text("""
import {createCompanionServer} from './companion/server.mjs';
import fs from 'node:fs';
const saved=fs.existsSync('fixture.json')?JSON.parse(fs.readFileSync('fixture.json')):{port:0};
const server=createCompanionServer({...saved,distDir:'Resources/dist',root:'Remote + 测试',initialFile:'cycle.tex'});
const {host,port,token}=await server.start();
fs.writeFileSync('fixture.json',JSON.stringify({host,port,token,useTLS:false}),{mode:0o600});
process.on('SIGTERM',async()=>{await server.stop();process.exit(0)});
""")
    app = root / "DD/Build/Products/Debug-iphonesimulator/TeXline Remote.app"
    subprocess.run(["codesign","--verify","--strict",app],check=True)
    subprocess.run(["xcrun","swiftc","-parse-as-library","-swift-version","6","-target",platform.machine()+"-apple-macosx14.0",
                    "-module-cache-path",os.environ.get("SWIFT_MODULECACHE_PATH",str(root/"modules")),
                    APPLE/"tools/DesktopScreenSmoke.swift","-o",root/"Screen"],check=True)
    screen = None
    device = sim("create","TeXline-"+uuid.uuid4().hex,args.device,args.runtime)
    try:
        sim("boot",device)
        sim("bootstatus",device,"-b")
        sim("ui",device,"appearance","light")
        sim("install",device,root / "DD/Build/Products/Debug-iphonesimulator/TeXline Remote.app")
        docs = Path(sim("get_app_container",device,BUNDLE,"data"))/"Documents"
        status=docs/"result"
        # "Code only" is a progress message. Only "Code" is the checkpoint.
        def reached(label):
            value = status.read_text() if status.exists() else ""
            return value == label or value.startswith("FAIL")

        def checkpoint(label):
            wait(lambda: reached(label),90)
            assert status.read_text()==label, status.read_text()
            if args.screenshot:
                time.sleep(1.1)
                sim("io",device,"screenshot",args.screenshot.resolve().with_name(label+".png"))
            (docs/label).touch()
        for _ in range(2):
            subprocess.run(["pdflatex","-no-shell-escape","-interaction=batchmode","-output-directory="+str(root),str(sample/"cycle.tex")],cwd=root,check=True)
        shutil.copyfile(root/"cycle.pdf",docs/"Graph theory.pdf")
        sim("launch",device,BUNDLE)
        for label in ["OfflineReader","OfflineNight","Library"]: checkpoint(label)
        wait(lambda:status.read_text() == "ColdDone")
        sim("terminate",device,BUNDLE)
        assert (docs/"Graph theory.pdf").read_bytes()==(root/"cycle.pdf").read_bytes()
        print("PASS offline first launch without server, local PDF, PencilKit, read copy, unchanged file")
        with subprocess.Popen(server_command,cwd=root) as server:
            try:
                # A cold hosted simulator can delay even starting the Node fixture.
                wait(lambda:(root/"fixture.json").exists() or server.poll() is not None, 60)
                assert server.poll() is None, "Companion fixture failed to start"
                for name in ["home","tmp"]: (root/name).mkdir()
                env=dict(os.environ,HOME=str(root/"home"),CFFIXED_USER_HOME=str(root/"home"),TMPDIR=str(root/"tmp"))
                screen = subprocess.Popen([root/"Screen"],cwd=root,env=env)
                wait(lambda:(root/"displayReady").exists() or screen.poll()!=None)
                assert (root/"displayReady").exists()
                if args.screenshot: (docs/"captureAppearance").touch()
                shutil.copy2(root/"fixture.json",docs)
                sim("launch",device,BUNDLE)
                status=docs/"result"
                def expect(label):
                    try:
                        wait(lambda: reached(label),90)
                    except RuntimeError:
                        print("status:",status.read_text() if status.exists() else "no status")
                        if args.screenshot: sim("io",device,"screenshot",args.screenshot.resolve().with_name("failed.png"))
                        raise
                    if status.read_text()!=label and args.screenshot:
                        sim("io",device,"screenshot",args.screenshot.resolve().with_name("failed.png"))
                        if status.read_text().startswith("FAIL ") and "UIEdgeInsets" in status.read_text():
                            args.screenshot.resolve().with_name("bounds.txt").write_text(status.read_text()[:1500])
                    assert status.read_text()==label, status.read_text()
                expect("Send")
                if args.screenshot:
                    shutil.copyfile(docs/"display.txt",args.screenshot.resolve().with_name("display.txt"))
                assert not (sample/"TeXline Reviews").exists()
                (root/"requestCompile").touch()
                (docs/"Send").touch()
                expect("Code")
                wait(lambda:(sample/"cycle.pdf").exists())
                wait(lambda:(root/"displayLoaded").exists(),16)
                if args.screenshot: shutil.copyfile(root/"Desktop.jpg",args.screenshot.resolve().with_name("Desktop.jpg"))
                checkpoint("Code")
                expect("Overview")
                movie = None
                try:
                    if args.screenshot:
                        movie = subprocess.Popen(["xcrun","simctl","io",device,"recordVideo","--codec=h264",
                                                  args.screenshot.resolve().with_name("Line.mov")])
                    for label in ["Overview","Map","Equation","ChangedNode"]:
                        expect(label)
                        checkpoint(label)
                finally:
                    if movie:
                        movie.send_signal(signal.SIGINT)
                        movie.wait(timeout=60)
                inbox = list((sample/"TeXline Reviews").glob("*.pdf"))
                assert len(inbox)==1 and b"/Ink" in inbox[0].read_bytes()
                if args.screenshot: shutil.copyfile(inbox[0], args.screenshot.resolve().with_name("synced.pdf"))
                print("PASS restart, explicit delivery, no upload on pairing, receipt dedup, source-only compile")
                for label in ["ChangeSystem", "SystemDark", "SystemLight", "DarkReader", "NightReader", "Reader", "Paper", "Ink"]:
                    expect(label)
                    if label=="ChangeSystem":
                        sim("ui",device,"appearance","dark")
                    if args.screenshot and label in ("SystemDark","SystemLight"):
                        shutil.copyfile(docs/(label+".png"),args.screenshot.resolve().with_name(label+".png"))
                    elif args.screenshot and label!="ChangeSystem":
                        time.sleep(1)
                        sim("io",device,"screenshot",args.screenshot.resolve().with_name(label+".png"))
                        if label == "Ink": shutil.copyfile(docs/"review.pdf",args.screenshot.resolve().with_name("review.pdf"))
                    if label=="SystemDark":
                        sim("ui",device,"appearance","light")
                    if label=="Reader":
                        print("PASS iPad native light/dark, live system changes, original and inverted paper")
                        (root/"revision.tex").write_text((sample/"cycle.tex").read_text().replace("Fourier modes","Revised modes"))
                        for _ in range(2):
                            subprocess.run(["pdflatex","-no-shell-escape","-interaction=batchmode","revision.tex"],cwd=root,check=True)
                        (root/"requestUpdate").touch()
                        os.replace(root/"revision.pdf",sample/"cycle.pdf")
                        assert screen.wait(18)==0
                    (docs/label).touch()
                expect("Ready")
                copies = list(sample.glob("cycle-review-*.pdf"))
                assert len(copies) == 1 and b"/Ink" in copies[0].read_bytes()
                assert b"/Ink" not in (sample/"cycle.pdf").read_bytes()
                print("PASS iPad immersive reader, overlay outline, PencilKit round-trip, page + version isolation, searchable PDF annotations, desktop copy, keyboard return + simulated typing strip")
                assert "% Layout" in (sample/"cycle.tex").read_text()
                assert (sample/"cycle.pdf").read_bytes().startswith(b"%PDF-")
                assert (sample/"cycle.synctex.gz").stat().st_size>0
                if args.screenshot:
                    time.sleep(2)
                    sim("io",device,"screenshot",args.screenshot.resolve())
                print("PASS iPad simulator: wrong token rejected, paired, simulator Keychain, save, TeX, SyncTeX output and PDF.js text")
                server.terminate()
                server.wait(10)
                expect("Restart")
                with subprocess.Popen(server_command,cwd=root) as restart:
                    try:
                        expect("PASS")
                        assert "% Offline" not in (sample/"cycle.tex").read_text()
                        print("PASS restarted Companion: workspace retained, offline draft retained without replay")
                    finally:
                        restart.terminate()
            finally:
                server.terminate()
                try: server.wait(10)
                except subprocess.TimeoutExpired: server.kill()
    finally:
        if screen and screen.poll() is None:
            screen.terminate()
            screen.wait(8)
        try: sim("shutdown",device)
        finally: sim("delete",device)
