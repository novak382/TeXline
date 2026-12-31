"""Paper Map hidden WebView2 regression. Requires Pillow, pdftotext and FFmpeg for --record."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile
import time

from PIL import Image, ImageDraw, ImageFont

from hidden_desktop import launch_in_hidden_desktop
from verify_performance import Memory, percentiles


def plots(out):
    # Synthetic plots drawn from a deterministic data set. No photos or network.
    width, height = 900, 610
    rng = random.Random(137)
    colors = ["#1e483b", "#356448", "#598253", "#88a759", "#b4bd67", "#d3c47d"]
    for i in range(2):
        image = Image.new("RGB", (width, height), "#f8f8f6")
        draw = ImageDraw.Draw(image)
        for row in reversed(range(48)):
            for col in range(69):
                x, y = 12 + col * 13, 18 + row * 12
                z = .48 + .19 * math.sin(.12 * col + .1 * row + i) + .12 * math.cos(.21 * row - .4 * i)
                z += .18 * math.cos(.15 * col - .17 * row) + rng.gauss(0, .08)
                x += rng.randrange(-2, 3)
                y += rng.randrange(-2, 3)
                r = max(2, 9 - int(z * 5))
                draw.ellipse((x-r, y-r, x+r, y+r), fill=colors[min(5, max(0, int(6*z)))])
        image.save(out / f"plot{i}.png")

    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("segoeui.ttf", 27)
    draw.line([(82, 35), (82, 543), (855, 543)], fill="#19191a", width=3)
    for i in range(5):
        x, y = 82 + 184*i, 543 - 120*i
        draw.line([(x, 543), (x, 551)], fill="#19191a", width=2)
        draw.line([(74, y), (82, y)], fill="#19191a", width=2)
        draw.text((x, 569), str(i / 4), fill="#19191a", font=font, anchor="mm")
        draw.text((61, y), str(i * 100), fill="#19191a", font=font, anchor="rm")
    for i in range(480):
        x = .015 + rng.random() * .98
        y = .75 - x * .51 + rng.gauss(0, .10)
        if 0 < y < 1:
            xx, yy = round(82 + 736*x), round(543 - 480*y)
            draw.ellipse((xx-3, yy-3, xx+4, yy+4), fill=colors[i % 4])
    draw.line([(82, 183), (818, 428)], fill="#232521", width=3)
    image.save(out / "biomass.png")


def fixtures(out, quick):
    def put(file, value):
        (out / file).write_bytes((value.strip() + "\n").encode("utf-8"))

    plots(out)
    spectral = r"""\documentclass[11pt]{article}
\usepackage{amsmath,amssymb,amsthm}
\usepackage[hidelinks]{hyperref}
\newtheorem{definition}{Definition}[section]
\newtheorem{lemma}{Lemma}[section]
\newtheorem{theorem}{Theorem}[section]
\newtheorem{corollary}[theorem]{Corollary}
\newtheorem{remark}[theorem]{Remark}
\title{Spectral estimates}
\begin{document}
\section{Definitions}
\begin{definition}[Hermitian matrix]\label{def:matrix}
A square matrix $A$ is Hermitian when $A=A^*$.
\end{definition}
\begin{definition}[Operator norm]\label{def:norm}
The Euclidean operator norm is $\sup_{\|x\|_2=1}\|Ax\|_2$.
\end{definition}
\section{Variational tools}
\begin{lemma}[Min--max principle]\label{lem:minmax}
For matrices in Definition~\ref{def:matrix}, the ordered eigenvalues satisfy the variational principle.
\end{lemma}
\begin{lemma}[Rayleigh bound]\label{lem:rayleigh}
By Definition~\ref{def:norm}, $|x^*Ex|\leq\|E\|_2$ for any unit vector $x$.
\end{lemma}"""
    context = r"""\section{Perturbation bounds}
\begin{theorem}[Continuity]\label{thm:continuity}
Ordered eigenvalues are continuous on the Hermitian matrices.
\end{theorem}

Fix Hermitian matrices $A$ and $E$ of the same size.
Order the eigenvalues nonincreasingly.
For a unit vector $x$ we have
\[
  x^*(A+E)x=x^*Ax+x^*Ex.
\]
We now estimate the change in each eigenvalue.

"""
    front = spectral + "\n"
    main = front + "%\n" * (136 - front.count("\n") - context.count("\n")) + context
    assert main.count("\n") == 136
    put("spectral.tex", main + r"""\begin{theorem}[Eigenvalue stability]\label{thm:weyl}
\[
  |\lambda_i(A+E)-\lambda_i(A)| \leq \|E\|_2.
\]
Use Lemma~\ref{lem:minmax} and Lemma~\ref{lem:rayleigh}.
\end{theorem}
\begin{proof}
Apply the variational formula to both matrices and interchange them.
\end{proof}

\begin{corollary}[Spectral stability]\label{cor:stability}
Theorem~\ref{thm:weyl} gives simultaneous control of the spectrum.
\end{corollary}
\begin{remark}[Sharpness]\label{rem:sharp}
Equality in Theorem~\ref{thm:weyl} holds for $E=tI$.
\end{remark}
\end{document}""")

    put("canopy.tex", r"""\documentclass[11pt]{article}
\usepackage{graphicx,booktabs}
\newenvironment{algorithm}{\par\medskip}{\par\medskip}
\title{Forest ecology}
\begin{document}
\section{Introduction}\label{sec:intro}
We compare two synthetic stands using the same inventory.
Field notes describe the extent of each plot.\footnote{Each plot covers one hectare.}
The inventory is described in the protocol~\cite{fieldbook}.

\section{Methods}\label{sec:methods}
A fixed grid establishes a common scale.
\begin{table}
  \caption{Field sites}\label{tab:sites}
  \begin{tabular}{lrr}
    \toprule
    Site & Trees & Canopy (\%)\\
    \midrule
    A & 128 & 87.4\\
    B & 135 & 82.1\\
    C & 119 & 76.8\\
    \bottomrule
  \end{tabular}
\end{table}

\begin{algorithm}\label{alg:cover}
Partition each stand into equal cells.\\
Count occupied cells across the grid.\\
Divide by the total number of cells.
\end{algorithm}

\section{Results}\label{sec:results}
\begin{figure}
  \centering
  \includegraphics[width=.46\linewidth]{plot0.png}
  \includegraphics[width=.46\linewidth]{plot1.png}
  \caption{Canopy cover}\label{fig:canopy}
\end{figure}
The grid in Figure~\ref{fig:canopy} follows Table~\ref{tab:sites}.
We report relative cover for each stand.

\begin{figure}
  \centering
  \includegraphics[width=.70\linewidth]{biomass.png}
  \caption{Biomass}\label{fig:biomass}
\end{figure}

\section{Discussion}\label{sec:discussion}
Compare Figure~\ref{fig:canopy} to Figure~\ref{fig:biomass}.
The same scale is used throughout.
\begin{thebibliography}{1}
\bibitem{fieldbook} Forest inventory protocol. Synthetic field notes.
\end{thebibliography}
\end{document}""")
    put("garden.tex", r"""\documentclass{ctexart}
\title{江南园林}
\begin{document}
\section{造园观}\label{sec:garden}
造园文献中的空间观念可对读《园冶》与《长物志》\cite{yuan,things}。
\section{借景}\label{sec:borrow}
视线的延伸把近处的庭院和远处的山林联系起来\cite{yuan,leisure}。
\begin{quote}近景与远景之间，留白形成过渡。\end{quote}
\section{叠山理水}\label{sec:water}
山石、水面和游线可从造园技法与观赏方式两个角度分析\cite{yuan,things,leisure}。
另见第\ref{sec:garden}节的讨论。
\bibliographystyle{plain}
\bibliography{garden}
\end{document}""")
    put("garden.bib", """@book{yuan, title={园冶}, author={计成}}
@book{things, title={长物志}, author={文震亨}}
@book{leisure, title={闲情偶寄}, author={李渔}}""")
    chapters, length = (10, 500) if quick else (100, 1000)
    master = [r"\documentclass{ctexart}", r"\begin{document}"]
    for n in range(chapters):
        master.append(r"\input{unit" + str(n) + "}")
        unit = [r"\section{区域 " + str(n) + r"}\label{s:" + str(n) + "}",
                r"参阅第 \ref{s:" + str((n + 1) % chapters) + r"} 节"]
        for k in range(length - 2):
            if k % 40 == 0:
                unit.append(r"\subsection{样点 " + str(k // 40 + 1) + "}")
            else:
                unit.append(f"样点 {k} 的观测记录与前次一致")
        put(f"unit{n}.tex", "\n".join(unit))
    put("survey.tex", "\n".join(master + [r"\end{document}"]))
    return chapters


def record(root, report):
    frames = report["frames"]
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required for --record")
    directory = root / "out" / "frames"
    controls = []
    for n, stamp in enumerate(frames):
        if not (directory / f"{n}.png").is_file():
            raise RuntimeError(f"Missing frame {n}")
        duration = (frames[n+1] - stamp) / 1000 if n + 1 < len(frames) else .45
        controls.extend([f"file '{n}.png'", f"duration {duration:.6f}"])
    if len(frames) < 10:
        raise RuntimeError("Too few recorded frames")
    controls.append(f"file '{len(frames)-1}.png'")
    (directory / "clip.ffconcat").write_text("\n".join(controls) + "\n", encoding="ascii")
    # Encode a shared palette in a separate pass to bound the encoder's memory.
    cmd = [ffmpeg, "-nostdin", "-loglevel", "error", "-threads", "2", "-f", "concat", "-i", "clip.ffconcat"]
    for args in (["-vf", "palettegen=stats_mode=full", "-frames:v", "1", "palette.png"],
                 ["-i", "palette.png", "-lavfi", "paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                  "-fps_mode", "vfr", "-loop", "0", "../../paper-map.gif"]):
        subprocess.run(cmd + args, cwd=directory, check=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)
    detail = report["details"]
    # Keep every physical pixel of the join visible. Nearest neighbour cannot hide a gap.
    for name, dest, origin in [("relations", "node", detail["relationsJoin"]),
                               ("source", "junction", detail["junction"]["origin"])]:
        x, y = (round(origin[axis] * detail["dpr"]) for axis in ("x", "y"))
        crop = f"crop=240:76:{max(0, x-92)}:{max(0, y-38)},scale=iw*4:ih*4:flags=neighbor"
        subprocess.run([ffmpeg, "-nostdin", "-loglevel", "error", "-i", f"../{name}.png", "-vf", crop,
                        f"../../{dest}-4x.png"], cwd=directory, check=True, timeout=40, creationflags=subprocess.CREATE_NO_WINDOW)
    subprocess.run(cmd + ["-i", "palette.png", "-lavfi", f"[0:v]{crop}[v];[v][1:v]paletteuse=dither=none",
                          "-fps_mode", "vfr", "-loop", "0", "../../junction-4x.gif"],
                   cwd=directory, check=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)


def drive(root, cfg, samples):
    app, out = root / "app", root / "out"
    memory = Memory()
    limit = 240 + 8 * cfg["cycles"]

    def observe(_desktop, pid):
        process = memory.kernel.OpenProcess(0x100000, False, pid)
        if not process:
            raise RuntimeError("Test process unavailable")
        start = time.monotonic()
        phase = "startup"
        phases = iter(["baseline", "functional", "stress", "closing", "idle"])
        expected = next(phases)
        try:
            while True:
                status = memory.kernel.WaitForSingleObject(process, 180)
                if not status:
                    return
                if status != 258 or time.monotonic() - start > limit:
                    raise RuntimeError(f"Host stopped responding during {phase}")
                if expected and (out / (expected + ".json")).is_file():
                    phase, expected = expected, next(phases, None)
                samples.append({"s": round(time.monotonic() - start, 2), "phase": phase, **memory.sample(pid)})
        finally:
            memory.kernel.CloseHandle(process)

    return launch_in_hidden_desktop(app / "TeXline-v2.exe", out / "spectral.tex", out, root / "profile", app,
                                    timeout_s=limit + 15, probe=observe)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--out-dir", type=Path, help="New directory for private app, profile and artifacts")
    parser.add_argument("--quick", action="store_true", help="10 sections instead of 100, 5000 source lines")
    parser.add_argument("--companion", action="store_true", help="Verify the independent map and native three-window arrangement")
    parser.add_argument("--stress-only", action="store_true", help="Isolate map memory without compilation or previews")
    parser.add_argument("--record", action="store_true", help="Encode actual WebView2 frames as a GIF")
    parser.add_argument("--cycles", type=int, default=8, help="Open and close the map on the large fixture 1..1000 times")
    parser.add_argument("--no-pdf", action="store_true", help="Skip the local pdfLaTeX and source sync checks")
    args = parser.parse_args()
    if not 1 <= args.cycles <= 1000:
        parser.error("Expected 1..1000 cycles")
    if args.companion and args.record:
        parser.error("--record requires the in-editor map. Run --companion separately for the three-window checks.")
    if args.stress_only and args.record:
        parser.error("--stress-only skips the recording scenario")
    root = args.out_dir.resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-map-"))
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
    cfg = {"companion": args.companion, "record": args.record, "cycles": args.cycles, "pdf": not args.no_pdf and not args.stress_only,
           "stressOnly": args.stress_only, "chapters": fixtures(out, args.quick)}
    (out / "PAPER_MAP_MODE.json").write_text(json.dumps(cfg), encoding="ascii")

    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    before = {f: digest(f) for f in out.iterdir() if f.is_file()}
    samples = []
    rc = drive(root, cfg, samples)
    report = json.loads((out / "paper-map.json").read_text(encoding="utf-8-sig"))
    errors = report["errors"]
    if rc:
        errors.append(f"Exit code {rc}")
    if any(not f.is_file() or digest(f) != expected for f, expected in before.items()):
        errors.append("A fixture was modified")
    if not samples:
        errors.append("Missing process samples")
    checks = report["checks"]
    if cfg["pdf"] and not cfg["companion"]:
        try:
            # Independently read only the rectangle actually displayed in the
            # tooltip, using Poppler instead of the app's SyncTeX/PDF.js stack.
            crop = report["details"]["tableCrop"]
            x, y, w, h = (float(n) for n in crop["bounds"].split(","))
            page = str(int(crop["page"]))
            contents = subprocess.check_output([
                "pdftotext", "-layout", "-enc", "UTF-8", "-r", "72",
                "-f", page, "-l", page, "-x", str(math.floor(x)), "-y", str(math.floor(y)),
                "-W", str(math.ceil(w) + 1), "-H", str(math.ceil(h) + 1),
                str(out / "canopy.pdf"), "-",
            ], timeout=15, creationflags=subprocess.CREATE_NO_WINDOW).decode("utf8")
            lines = [" ".join(line.split()) for line in contents.splitlines()]
            report["details"]["popplerRows"] = lines
            checks["typesetValues"] = all(row in lines for row in
                                          ["A 128 87.4", "B 135 82.1", "C 119 76.8"])
        except (KeyError, OSError, ValueError, subprocess.SubprocessError) as exc:
            errors.append(f"Compiled table: {exc}")
    failed = [key for key in checks if not checks[key]]
    if failed:
        errors.append("Failed assertions " + str(failed))
    if args.record:
        try:
            record(root, report)
        except (RuntimeError, OSError, KeyError, subprocess.SubprocessError) as exc:
            errors.append(f"Recording failed: {exc}")
    report["cfg"] = cfg
    report["hostSha256"] = digest(app / "TeXline-v2.exe")
    report["frontendSha256"] = digest(app / "dist" / "index.html")
    report["memory"] = {phase: percentiles([item["privateMiB"] for item in samples if item["phase"] == phase])
                        for phase in ("baseline", "functional", "stress", "closing", "idle")}
    report["missedProcessReads"] = sum(item["missing"] for item in samples)
    report["passed"] = not errors and checks.get("completed") is True
    (root / "memory.json").write_text(json.dumps(samples, indent=2), encoding="utf-8")
    (root / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("checks", len(checks), "failed", failed, "errors", errors)
    return int(not report["passed"])


if __name__ == "__main__":
    raise SystemExit(main())
