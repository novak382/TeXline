"""Build an isolated hidden WebKit test application, or test native file/TeX services."""
import argparse
import os
from pathlib import Path
import plistlib
import platform
import shutil
import subprocess
import tempfile
import uuid

APPLE = Path(__file__).resolve().parents[1]
SAMPLE = APPLE / "sample"


def run(root, mode, cli=None):
    build = root / "source"
    for sub in ("Shared", "macOS", "tools"):
        shutil.copytree(APPLE / sub, build / sub)
    env = os.environ.copy()
    for name in ("home", "tmp"):
        (root / name).mkdir()
    env.update(HOME=str(root / "home"), CFFIXED_USER_HOME=str(root / "home"), TMPDIR=str(root / "tmp"))
    swift = ["xcrun", "swiftc", "-swift-version", "6", "-target", platform.machine() + "-apple-macosx14.0",
             "-module-cache-path", os.environ.get("SWIFT_MODULECACHE_PATH", str(root / "modules"))]
    if mode == "services":
        files = ["Shared/RpcProtocol.swift", "macOS/FileAndWatchService.swift", "macOS/TexEngineService.swift",
                 "tools/RemoteTests.swift", "iPadOS/RemoteRpcTransport.swift", "tools/MacServices.swift"]
        (build / "iPadOS").mkdir()
        shutil.copy2(APPLE / files[-2], build / files[-2])
        binary = root / "MacServices"
        subprocess.run(swift + files + ["-o", binary], cwd=build, check=True)
        subprocess.run([binary, SAMPLE], cwd=root, env=env, check=True, timeout=90)
        return
    app = root / "TeXlineSmoke.app"
    contents = app / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    shutil.copytree(APPLE / "Resources/dist", contents / "Resources/dist")
    shutil.copytree(SAMPLE, root / "TeXline 测试 + 1")
    main = root / "TeXline 测试 + 1/main.tex"
    main.write_text(main.read_text().replace(r"\end{document}",
                    "\\newpage Second page\\newpage Third page\n\\end{document}"))
    with (contents / "Info.plist").open("wb") as stream:
        plistlib.dump(dict(CFBundleIdentifier="dev.texline.smoke." + uuid.uuid4().hex,
                           CFBundleName="TeXlineSmoke", CFBundlePackageType="APPL",
                           CFBundleExecutable="TeXlineSmoke", LSUIElement=True, LSMinimumSystemVersion="14.0"), stream)
    files = sorted(build.glob("Shared/*.swift")) + sorted(build.glob("macOS/*.swift"))
    if mode == "paper":
        if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or not env.get("TEXLINE_SHOTS"):
            raise RuntimeError("Paper window captures require an isolated hosted runner")
        shutil.copyfile(SAMPLE / "cycle.tex", main)
        swift += ["-D", "TEXLINE_PAPER_TEST"]
        files += [build / "tools/PaperSmoke.swift", build / "tools/qa_continuity.swift",
                  build / "tools/footprint_scenario.swift"]
        if env.get("TEXLINE_TREE"):
            swift += ["-O"]
    binary = contents / "MacOS/TeXlineSmoke"
    if mode == "sandbox":
        shutil.copytree(main.parent, contents / "Resources/Sample")
        swift += ["-D", "TEXLINE_STORE"]
    if mode == "direct":
        swift += ["-D", "TEXLINE_DIRECT"]
    subprocess.run(swift + ["-D", "TEXLINE_SMOKE", *files, "tools/MacSmoke.swift", "-o", binary],
                   cwd=build, check=True)
    if mode == "sandbox":
        subprocess.run(["codesign", "--force", "--sign", "-", "--entitlements", build / "macOS/TeXlineStore.entitlements", app], check=True)
        subprocess.run(["codesign", "--verify", "--strict", app], check=True)
    if mode == "direct":
        from direct_runtime import sign
        sign(app, entitlements=build / "macOS/TeXlineMac.entitlements")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    if mode == "bundle":
        print(app)
        return
    try:
        if mode == "paper" and env.get("TEXLINE_TREE"):
            from tree_memory import sample
            sample(binary, root, env)
            assert main.read_bytes() == (SAMPLE / "cycle.tex").read_bytes()
        elif cli:
            from test_control import exercise
            assert mode == "direct"
            exercise(binary, root, env, main, cli.resolve())
        else:
            subprocess.run([binary], cwd=root, env=env, check=True, timeout=150)
            if mode == "paper":
                # A second invocation reuses only the disposable executable.
                # Both inputs are isolated fixture copies. Never touch the repo sample.
                print((root / "smoke.log").read_text())
                original = (SAMPLE / "cycle.tex").read_text()
                assert main.read_text() == original
                # Keep line 137 fixed but put actual source underneath the
                # moving lens. An empty white margin hides backdrop changes.
                context = r"""\medskip
\noindent\textbf{Notation.}
Write $V=\{0,1,2,3\}$ for the
vertices of the four-cycle.
Let $P$ act on functions
$f:V\to\mathbb{R}$ by averaging
over the two adjacent vertices.
The constant function $\mathbf{1}$
satisfies $P\mathbf{1}=\mathbf{1}$.
\par\smallskip
% 转移矩阵 · Transition matrix
"""
                extra = original.replace(r"\section{A walk on a ring}",
                    "\n"*(117-context.count("\n")) + context + r"\section{A walk on a ring}",1)
                extra = extra.replace(r" (Pf)(j)=\frac{f(j-1)+f(j+1)}{2}.",
                    r""" P=\tfrac12
 \begin{pmatrix}
   0 & 1 & 0 & 1 \\[2pt]
   1 & 0 & 1 & 0 \\
   0 & 1 & 0 & 1 \\
   1 & 0 & 1 & 0
 \end{pmatrix}.""",1)
                assert extra.splitlines()[136] == r"\begin{equation}\label{eq:walk}" and "pmatrix" in extra
                main.write_text(extra)
                subprocess.run([binary], cwd=root, env=dict(env,TEXLINE_PROBE_MATRIX="1"), check=True,timeout=150)
                assert main.read_text() == extra
    finally:
        if (root / "smoke.log").exists():
            print((root / "smoke.log").read_text())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["services", "smoke", "sandbox", "direct", "paper", "bundle"], default="services", nargs="?")
    parser.add_argument("--cli", type=Path)
    args = parser.parse_args()
    if args.mode == "bundle":
        run(Path(tempfile.mkdtemp(prefix="texline-webkit-")), args.mode)
    else:
        with tempfile.TemporaryDirectory(prefix="texline-mac-") as directory:
            run(Path(directory).resolve(), args.mode, args.cli)
