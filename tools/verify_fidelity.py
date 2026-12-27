"""Fidelity regression in a private TeXline copy on a hidden desktop.

All sources, images, authors and numbers are synthetic. The driver changes one
fixture while a dialog is live, then restores the exact bytes after inspection.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

from PIL import Image

from hidden_desktop import launch_in_hidden_desktop
from verify_paper_map import plots

SOURCE = r"""% texline-fidelity-fixture
\documentclass[11pt]{article}
\usepackage[margin=23mm]{geometry}
\usepackage{graphicx,booktabs,amsmath,subcaption}
\usepackage[backend=bibtex,style=authoryear]{biblatex}
\addbibresource{forest.bib}
\begin{document}
\section{Canopy structure}
We compare matched stands in two plots.
The survey follows a common protocol
\parencite[pp.~32--35]{smith2020,jones2022}.
\input{field-notes}

\begin{table*}[t]
  \centering
  \caption[Field data]{Two samples of \textbf{canopy} cover}
  \label{tab:main}
  \begin{tabular}{lrrr}
    \toprule
    Site & Area (ha) & Trees & Canopy (\%) \\
    \midrule
    Ridge  & 1.2 & 128 & 87.4 \\[4pt]
    Valley & 1.4 & 135 & 84.9 \\ % survey II
    Stream & 1.6 & 119 & 76.8 \\
    \bottomrule
  \end{tabular}
\end{table*}

\begin{figure*}[t]
  \centering
  \begin{subfigure}[t]{0.70\linewidth}
    \includegraphics[width=\linewidth]{plot0.png}
    \caption{Ridge}\label{fig:ridge}
  \end{subfigure}\hfill
  \begin{subfigure}[t]{0.25\linewidth}
    \includegraphics[width=\linewidth]{plot1.png}
    \caption{Valley}\label{fig:valley}
  \end{subfigure}
  \caption{Canopy cover}\label{fig:paired}
\end{figure*}

\section{Spatial dependence}
The two sites in Figure~\ref{fig:paired}
share the protocol in Table~\ref{tab:main}.
We write the estimated coefficients as
\[
  B =
  \begin{pmatrix}
    0.72 & -0.04 \\[3pt]
    0.13 &  0.85
  \end{pmatrix}.
\]
\printbibliography
\end{document}
"""
CHAPTER = r"""% !TeX root = canopy-fidelity.tex
\subsection{Field notes}
For the pilot plot, see \cite[pp.~32--35]{smith2020}.
For the remaining sites, see
\parencites[see][p.~12]{smith2020}[cf.][pp.~32--35]{jones2022}.
"""
BIBLIOGRAPHY = r"""% Synthetic demo records, not publication metadata
@book{smith2020,
  author = {Smith, Ada and Qiu, Noor and Doe, J.},
  title = {Field methods for {forest} surveys},
  year = {2020},
  publisher = {Example Press}
}
@book{jones2022,
  author = {Jones, Ana and Wang, Lin},
  title = {Two plots},
  year = {2022},
  publisher = {Example Press}
}
"""
EDIT = dict(table=('84.9', '85.7'), figure=('Canopy cover', 'Canopy cover by site'),
            matrix=('0.72', '0.81'), citation=('pp.~32--35', 'pp.~44--49'))
NAME = "canopy-fidelity"
FLAGS = subprocess.CREATE_NO_WINDOW


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compile_project(dest, source):
    """No project scripts. Build each artifact with independent auxiliaries."""
    dest.mkdir(parents=True)
    (dest / (NAME + ".tex")).write_bytes(source.encode("utf8"))
    (dest / "field-notes.tex").write_bytes(CHAPTER.encode("utf8"))
    (dest / "forest.bib").write_bytes(BIBLIOGRAPHY.encode("utf8"))
    plots(dest)
    latex = ["pdflatex", "-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode",
             "-file-line-error", "-synctex=1", NAME + ".tex"]
    times = []
    for n, args in enumerate((latex, ["bibtex", NAME], latex, latex)):
        start = time.monotonic()
        with (dest / f"run-{n}.log").open("wb") as log:
            subprocess.run(args, cwd=dest, stdout=log, stderr=subprocess.STDOUT,
                           timeout=50, check=True, creationflags=FLAGS)
        times.append(round(time.monotonic() - start, 3))
    log = (dest / (NAME + ".log")).read_text("latin1")
    if "undefined references" in log or "undefined citations" in log:
        raise RuntimeError("Unresolved cross-references")
    aux = (dest / (NAME + ".aux")).read_text("latin1")
    if any(r"\newlabel{" + label + "}" not in aux for label in ["tab:main", "fig:ridge", "fig:valley", "fig:paired"]):
        raise RuntimeError("Label missing from compiled .aux")
    pdf = dest / (NAME + ".pdf")
    text = subprocess.check_output(["pdftotext", "-layout", pdf.name, "-"], cwd=dest,
                                    timeout=10, creationflags=FLAGS).decode("utf8")
    (dest / "paper.txt").write_text(text, encoding="utf8")
    for rendered in ["85.7" if "85.7" in source else "84.9", "0.81" if "0.81" in source else "0.72",
                     "Canopy cover by site" if "Canopy cover by site" in source else "Canopy cover",
                     "44–49" if "44--49" in source else "32–35", "Smith", "Wang", "Valley"]:
        if rendered not in text:
            raise RuntimeError("Missing PDF text: " + rendered)
    return dict(pdfSha256=digest(pdf), sourceSha256=digest(dest / (NAME + ".tex")), processSeconds=times)


def encode(root, frames):
    if len(frames) < 25:
        raise RuntimeError("Insufficient recording")
    target = root / "out" / "frames"
    manifest = []
    for n, t in enumerate(frames):
        dt = (frames[n+1] - t) / 1000 if n + 1 < len(frames) else .55
        manifest += [f"file '{n}.png'", f"duration {dt:.6f}"]
    manifest.append(f"file '{len(frames)-1}.png'")
    (target / "capture.ffconcat").write_text("\n".join(manifest) + "\n", encoding="ascii")
    common = ["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "2", "-f", "concat", "-i", "capture.ffconcat"]
    vf = "scale=1100:-2:flags=lanczos"
    for args in (["-vf", vf + ",palettegen", "-frames:v", "1", "palette.png"],
                 ["-i", "palette.png", "-lavfi", f"[0:v]{vf}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                  "-fps_mode", "vfr", "-loop", "0", "../../fidelity.gif"]):
        subprocess.run(common + args, cwd=target, creationflags=FLAGS, check=True, timeout=120)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    p.add_argument("--out-dir", type=Path)
    p.add_argument("--record", action="store_true")
    args = p.parse_args()
    root = args.out_dir.resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-fidelity-"))
    if args.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    app, out = root / "app", root / "out"
    for folder in (app, out, root / "profile"):
        folder.mkdir()
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(args.release / name, app / name)
    shutil.copytree(args.release / "dist", app / "dist")
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    if args.record:
        (out / "frames").mkdir()
        (out / "RECORD.json").write_text("true", encoding="ascii")
    compiled = {"before": compile_project(root / "before", SOURCE)}
    for filename in (NAME + ".tex", NAME + ".pdf", NAME + ".synctex.gz", "plot0.png", "plot1.png", "forest.bib", "field-notes.tex"):
        shutil.copy2(root / "before" / filename, out / filename)
    before = {path: digest(path) for path in out.iterdir() if path.is_file()}
    initial = out / (NAME + ".tex")
    activity = []

    def race(_desktop, _pid):
        deadline = time.monotonic() + 260
        for name in EDIT:
            for action in ("race", "restore"):
                marker = out / f"{action}-{name}.json"
                while not marker.is_file():
                    if time.monotonic() > deadline or (out / "fidelity.json").is_file():
                        return
                    time.sleep(.05)
                payload = (f"% external {name}\n" if action == "race" else "") + SOURCE
                temp = out / f"{action}-{name}.tmp"
                temp.write_bytes(payload.encode("utf8"))
                temp.replace(initial)
                activity.append(dict(action=action, name=name, sha=digest(initial)))

    exe = app / "TeXline-v2.exe"
    rc = launch_in_hidden_desktop(exe, initial, out, root / "profile", app, timeout_s=310, probe=race)
    report = json.loads((out / "fidelity.json").read_text("utf-8-sig"))
    report.update(exit=rc, activity=activity, compiled=compiled, exe=digest(exe),
                  dist={x.relative_to(app).as_posix(): digest(x) for x in (app / "dist").rglob("*") if x.is_file()})
    errors = report["errors"]
    if rc:
        errors.append("Non-zero exit")
    if len(activity) != len(EDIT) * 2:
        errors.append("Incomplete external writes")
    if any(not path.is_file() or digest(path) != sha for path, sha in before.items()):
        errors.append("Fixture bytes not restored")
    for name, (old, new) in EDIT.items():
        path = out / (name + "-source.json")
        if SOURCE.count(old) != 1 or not path.is_file():
            errors.append("Missing unique edit " + name)
            continue
        edited = json.loads(path.read_text("utf-8-sig"))["edited"]
        if edited != SOURCE.replace(old, new):
            errors.append("Unexpected output " + name)
            continue
        try:
            compiled[name] = compile_project(root / ("after-" + name), edited)
        except Exception as exc:
            errors.append("Compilation " + name + " " + str(exc))
    if args.record:
        try:
            encode(root, report["frames"])
        except Exception as exc:
            errors.append(str(exc))
    checks = report["checks"]
    for key in ("pristine", "main.pristine", "table.nested", "figure.under26s", "figure.tex",
                "figure.released", "citation.metadata", "citation.form", "chapter.biblatex",
                "chapter.command", "chapter.undo", "chapter.group", "chapter.groupUndo", "released", "completed"):
        if not checks.get(key):
            errors.append("Failed or missing " + key)
    for name in EDIT:
        for key in ("noOp", "exact", "undo", "redo", "undoAgain", "external", "restored"):
            if not checks.get(name + "." + key):
                errors.append(f"Failed or missing {name}.{key}")
    for name in ("original", "figure-tex", "chapter", "chapter-group",
                 *(name + suffix for name in EDIT for suffix in ("", "-edited", "-applied"))):
        try:
            with Image.open(out / (name + ".png")) as img:
                if img.width < 1024 or img.height < 600 or img.convert("L").getextrema()[0] >= 200:
                    errors.append("Empty or undersized capture " + name)
        except OSError as exc:
            errors.append(str(exc))
    (root / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print("Checks", len(checks), "compiled", list(compiled), "external writes", len(activity),
          "recorded frames", len(report["frames"]), "errors", errors)
    return int(bool(errors) or not checks.get("completed"))


if __name__ == "__main__":
    raise SystemExit(main())
