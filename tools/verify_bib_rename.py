"""R3 offline WebView2 acceptance on an isolated, synthetic four-file paper."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile

from hidden_desktop import launch_in_hidden_desktop


ROOT = "bib-rename-fixture.tex"
CHILD = "methods.tex"
APPENDIX = "appendix.tex"
BIB = "references.bib"
OLD, NEW = "river2020", "river2025"


def expected(key, draft=False):
    main = r"""% bib-rename-fixture
\documentclass{article}
\usepackage{natbib}
\newcommand{\prior}{\cite{KEY}}
\begin{document}
\section{River observations}
The earlier survey \prior{} is revisited in \citep[pp.~32--35]{KEY,existing}.
\input{methods}
\input{appendix}
\texttt{\string\cite{river2020}}
\bibliographystyle{plainnat}
\bibliography{references}
\end{document}
""".replace("KEY", key)
    methods = ("% 未保存的补记\n\\cite{" + key + "}\n" if draft else "") + "\\section{Methods}\n"
    for index in range(1, 14):
        methods += "Site %d follows \\citep[p.~%d]{%s}.\n" % (index, index, key)
    appendix = ("\\appendix\r\n\\section{Archive}\n"
                "\\providecommand{\\record}{\\citet{" + key + "}}\r\n"
                "\\record{} % \\cite{river2020}\n")
    bibliography = ("@article{" + key + ",\r\n  title = {River {Basin} Survey},\n"
                    "  author = {{Field Group}},\r\n  year = {2020}\n}\r\n"
                    "@book{existing,\n  title = {Earlier records},\r\n"
                    "  crossref = {" + key + "}\r\n}\n")
    return {ROOT: main, CHILD: methods, APPENDIX: appendix, BIB: bibliography}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--out-dir", type=Path)
    args = parser.parse_args()
    root = args.out_dir.resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-rename-"))
    if args.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    app, out, profile = root / "app", root / "out", root / "profile"
    for path in (app, out, profile):
        path.mkdir()
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    for name in ("TEXMFHOME", "TEXMFVAR", "TEXMFCONFIG", "TEXMFCACHE", "TEMP", "TMP"):
        (root / name).mkdir()
        os.environ[name] = str(root / name)
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(args.release / name, app / name)
    shutil.copytree(args.release / "dist", app / "dist")
    for name, content in expected(OLD).items():
        (out / name).write_bytes(content.encode("utf-8-sig" if name == BIB else "utf-8"))
    baseline = {name: digest(out / name) for name in expected(OLD)}
    exe = app / "TeXline-v2.exe"
    code = launch_in_hidden_desktop(exe, out / ROOT, out, profile, app, timeout_s=140)
    result = json.loads((out / "bib-rename.json").read_text("utf-8-sig"))
    result.update(exit=code, exe=digest(exe), beforeSha=baseline,
                  dist={p.relative_to(app).as_posix(): digest(p) for p in (app / "dist").rglob("*") if p.is_file()})
    errors = result["errors"]
    if code:
        errors.append(f"Host exit {code}")
    if not result["checks"].get("clean") or len(result["checks"]) < 41 or not all(result["checks"].values()):
        errors.append("Incomplete WebView2 checks")
    result["afterSha"] = {name: digest(out / name) if (out / name).is_file() else None for name in baseline}
    if result["afterSha"] != baseline:
        errors.append("Disk content changed")
    before = {name: text for name, text in expected(OLD, draft=True).items() if name in (ROOT, CHILD)}
    for stage, target in [("before", before), ("after", expected(NEW, draft=True)), ("undo", before)]:
        actual = result["snapshots"].get(stage, {})
        if target != actual:
            errors.append(stage + " mismatch " + str([name for name in set(actual) | set(target)
                                                       if actual.get(name) != target.get(name)]))
    for name, count in {ROOT: 2, CHILD: 14, APPENDIX: 1, BIB: 2}.items():
        lines = result["previews"].get(name, [])
        # Independent fixture annotations. Only two literal occurrences are
        # excluded, one in a command example and one in a source comment.
        positions = [f"{n}:{line.index(OLD) + 1}" for n, line in enumerate(expected(OLD, draft=True)[name].splitlines(), 1)
                     if OLD in line and r"\string" not in line and r"% \cite" not in line]
        if [line.partition("  ")[0] for line in lines] != positions:
            errors.append("Wrong preview positions " + name)
        if len(lines) != count or any(OLD + " → " + NEW not in line for line in lines):
            errors.append("Incomplete preview " + name)
    for name in ("preview", "paged", "applied", "undo"):
        shot = out / ("bib-rename-" + name + ".png")
        if not shot.is_file() or not shot.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
            errors.append("Missing capture " + name)
    (root / "report.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), "utf-8")
    print("WebView2", len(result["checks"]), "checks", result.get("status"), errors)
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
