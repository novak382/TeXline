"""Offline R8 verification on private, synthetic journals and projects only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

from hidden_desktop import launch_in_hidden_desktop

MAIN = r"""% citation-reliability-fixture
\documentclass{article}
\usepackage[round]{natbib}
\begin{document}
\input{survey}
\bibliographystyle{plainnat}
\bibliography{papers,more}
\end{document}
"""
SURVEY = r"""% !TeX root = citation-notebook.tex
\section{Foliage and river width}
Our field methods follow \cite{alpha}.
For a second sample, see \citealt{beta}.

Supplementary records use \citeauthor{beta} \citeyearpar{beta}.
"""
BIBER = r"""\documentclass{article}
\usepackage[backend=biber,style=authoryear]{biblatex}
\addbibresource{papers.bib}
\addbibresource{more.bib}
\begin{document}
\input{volumes}
\printbibliography
\end{document}
"""
VOLUMES = r"""% !TeX root = biber-root.tex
\section{Field notebooks}
Comparison by volume
\pvolcites{2}[p.~8]{alpha}
 [see]{3}[pp.~40--45]{beta}.

Earlier accounts appear in \textcites{alpha}[p.~51]{beta}.
"""
PAPERS = r"""% Synthetic verification records, not real publications
@string{river = "Example journal"}
@article{alpha,
  title = {  Trial {A {nested}} group  },
  author = {{River and Soil Group} and Garc{\'i}a, E.},
  journal = river # { Reports},
  year = 2020,
  volume = 3,
  pages = {2--58},
  note = {Local field notes}
}
""".replace("\n", "\r\n")
MORE = r"""% Synthetic verification records, not real publications
@book{beta,
  author = {Smith, Alex and Fox, J.},
  title = {River banks},
  publisher = {Example Press},
  year = {2024}
}
"""
FIXTURE = {"citation-notebook.tex": MAIN, "survey.tex": SURVEY, "biber-root.tex": BIBER,
           "volumes.tex": VOLUMES, "papers.bib": PAPERS, "more.bib": MORE}
UPDATES = {
    "bibliography": PAPERS.replace("Trial {A {nested}} group", "Updated {A {nested}} group"),
    "natbib": SURVEY.replace(r"\cite{alpha}", r"\citep[pp.~14--16]{alpha,beta}"),
    "combined": SURVEY.replace("Supplementary", r"\citet{alpha,beta}Supplementary"),
    "volume": VOLUMES.replace("[see]{3}[pp.~40--45]", "[also]{3}[pp.~32--35]"),
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fixtures(folder, changes=None):
    folder.mkdir()
    for name, original in FIXTURE.items():
        value = (changes or {}).get(name, original)
        (folder / name).write_bytes(value.encode("utf-8-sig" if name == "papers.bib" else "utf-8"))


def compile_one(root, backend, edits=None):
    folder = root / (backend + ("-after" if edits else "-before"))
    biber = backend == "biber"
    name = "biber-root" if biber else "citation-notebook"
    changes = None if not edits else {"survey.tex": edits["natbib"], "volumes.tex": edits["volume"],
                                      "papers.bib": edits["bibliography"]}
    fixtures(folder, changes)
    tex = ["pdflatex", "-no-shell-escape", "-halt-on-error", "-file-line-error",
           "-interaction=nonstopmode", "-synctex=1", name + ".tex"]
    durations = []
    for i, command in enumerate((tex, ["biber", "--noconf", name] if biber else ["bibtex", name], tex, tex)):
        start = time.monotonic()
        with (folder / f"run-{i}.log").open("wb") as log:
            # A private first Biber run must unpack its own Perl runtime.
            subprocess.run(command, cwd=folder, stdout=log, stderr=subprocess.STDOUT,
                           timeout=360 if command[0] == "biber" else 100, check=True,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        durations.append(round(time.monotonic() - start, 3))
    pdf = folder / (name + ".pdf")
    body = subprocess.check_output(["pdftotext", "-enc", "UTF-8", "-layout", pdf.name, "-"], cwd=folder,
                                   timeout=15, creationflags=subprocess.CREATE_NO_WINDOW).decode("utf-8")
    (folder / "paper.txt").write_text(body, encoding="utf-8")
    log = (folder / (name + ".log")).read_text("latin1")
    if "undefined references" in log or "undefined citations" in log or "Please (re)run Biber" in log:
        raise RuntimeError("Unresolved references in " + str(folder))
    aux = (folder / (name + ".aux")).read_text("latin1")
    bbl = (folder / (name + ".bbl")).read_text("latin1")
    for key in ("alpha", "beta"):
        if key not in bbl or "{" + key + "}" not in aux:
            raise RuntimeError("Missing key " + key)
    expected = ["Smith", "2024", "2020", "Updated" if edits else "Trial"]
    if biber:
        expected += ["32–35" if edits else "40–45", "51"]
    elif edits:
        expected.append("14–16")
    for token in expected:
        if token not in body:
            raise ValueError("PDF text mismatch in " + folder.name + " " + token)
    return dict(library=backend, edited=bool(edits), sha=digest(pdf), seconds=durations, pdfExpected=expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--out-dir", type=Path)
    parser.add_argument("--tex-only", action="store_true")
    parser.add_argument("--ui-only", action="store_true")
    args = parser.parse_args()
    if args.tex_only and args.ui_only:
        parser.error("Choose one mode")
    root = args.out_dir.resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-citations-"))
    if args.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    os.environ["TEXMFOUTPUT"] = str(root)
    os.environ["LC_ALL"] = "C"
    for key in ("TEXMFVAR", "TEXMFCONFIG", "PAR_GLOBAL_TMPDIR"):
        private = root / key.lower()
        private.mkdir()
        os.environ[key] = str(private)
    report = dict(errors=[], checks={}, mode="synthetic", compiled=[])
    edits = UPDATES if args.tex_only else {}
    if not args.tex_only:
        app, out = root / "app", root / "out"
        app.mkdir()
        (root / "profile").mkdir()
        for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
            shutil.copy2(args.release / name, app / name)
        shutil.copytree(args.release / "dist", app / "dist")
        fixtures(out)
        initial = {path: digest(path) for path in out.iterdir()}
        exe = app / "TeXline-v2.exe"
        events = []

        def external_change(_desktop, _pid):
            deadline = time.monotonic() + 120
            for action in ("race", "restore"):
                marker = out / ("citation-" + action + ".json")
                while not marker.is_file():
                    if time.monotonic() > deadline or (out / "citations.json").exists():
                        return
                    time.sleep(.05)
                content = PAPERS.replace("Local field notes", "External notes") if action == "race" else PAPERS
                alt = out / ("separate-" + action + ".tmp")
                alt.write_bytes(content.encode("utf-8-sig"))
                alt.replace(out / "papers.bib")
                events.append({"action": action, "sha": digest(out / "papers.bib")})

        rc = launch_in_hidden_desktop(exe, out / "citation-notebook.tex", out, root / "profile", app,
                                      timeout_s=175, probe=external_change)
        observed = json.loads((out / "citations.json").read_text("utf-8-sig"))
        report.update(observed, exit=rc, exe=digest(exe), externalEvents=events,
                      dist={p.relative_to(app).as_posix(): digest(p) for p in (app / "dist").rglob("*") if p.is_file()})
        edits = observed["edits"]
        errors = report["errors"]
        if rc:
            errors.append(f"Host exit {rc}")
        if not report["checks"].get("disposed") or len(observed["checks"]) < 30 or len(events) != 2:
            errors.append("Incomplete execution")
        if any(not path.is_file() or digest(path) != sha for path, sha in initial.items()):
            errors.append("Source bytes changed")
        for key, expected in UPDATES.items():
            if edits.get(key) != expected:
                errors.append("Wrong source " + key)
        print("WebView2", len(observed["checks"]), "errors", errors, flush=True)
    if not args.ui_only:
        for mode in ("bibtex", "biber"):
            for changes in (None, edits if edits == UPDATES else {}):
                if changes == {}:
                    continue
                try:
                    result = compile_one(root, mode, changes)
                    report["compiled"].append(result)
                    print(result, flush=True)
                except Exception as exc:
                    report["errors"].append(str(exc))
                    print(exc, flush=True)
    (root / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return int(bool(report["errors"]))


if __name__ == "__main__":
    raise SystemExit(main())
