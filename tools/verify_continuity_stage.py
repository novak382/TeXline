"""Verify reading anchors and local history across two private WebView2 sessions."""
import argparse
import json
import os
from pathlib import Path
import shutil
import struct
import tempfile
import uuid
import zlib

from hidden_desktop import launch_in_hidden_desktop


SEED = "% TeXline continuity fixture\n\\documentclass{article}\n\\begin{document}\n\\end{document}\n"
PAPER = r"""\documentclass[11pt]{ctexart}
\usepackage{amsmath,amssymb,amsthm}
\newtheorem{theorem}{定理}

\begin{document}
\section{谱的变分刻画}

设 $A \in \mathbb{R}^{n\times n}$ 为实对称矩阵。
记其特征值为 $\lambda_1 \geq \cdots \geq \lambda_n$。

\begin{theorem}[Rayleigh 商]\label{thm:rayleigh}
对任意非零向量 $x$，有
\[
  \lambda_n \leq \frac{x^\top Ax}{x^\top x} \leq \lambda_1 .
\]
\end{theorem}

\begin{proof}
取 $A$ 的一组标准正交特征向量 $u_1,\ldots,u_n$。
令 $x = \sum_{i=1}^n c_i u_i$，由正交性可得
\[
  \frac{x^\top Ax}{x^\top x}
    = \frac{\sum_i \lambda_i c_i^2}{\sum_i c_i^2}.
\]
右端是特征值的凸组合，因此结论成立。
\end{proof}

\section{等号条件}
当且仅当 $x$ 属于最大特征值的特征子空间时，上界取等。
下界的情形类似。
\end{document}
"""
EDIT = "记其特征值为"
EDITS = [EDIT, "将其特征值按降序排列为", "按从大到小的顺序记特征值为"]
READING = "右端是特征值的凸组合"
PREAMBLE = "\\usepackage{mathtools}\n\\usepackage{bm}\n\\usepackage{microtype}\n"
STUDY = r"""\documentclass{article}
\usepackage{graphicx}
\begin{document}
Historical manuscript
\input{chapter}
\includegraphics[width=2cm]{sample.png}
\cite{outside}
\input{works.bbl}
\end{document}
"""


def sample_image(level):
    """One synthetic grayscale pixel, for an offline graphicx fixture."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes((0, level)))) + chunk(b"IEND", b""))


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--out-dir", type=Path, help="New directory for app, profile and reports")
    parser.add_argument("--reliability", action="store_true", help="Also exercise IndexedDB races and real local TeX previews")
    opts = parser.parse_args()
    root = opts.out_dir.resolve() if opts.out_dir else Path(tempfile.mkdtemp(prefix="texline-continuity-"))
    if opts.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    app, out, profile = root / "app", root / "out", root / "profile"
    for folder in (app, out, profile):
        folder.mkdir()
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(opts.release / name, app / name)
    shutil.copytree(opts.release / "dist", app / "dist")
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    seed, paper = out / "seed.tex", out / "rayleigh.tex"
    seed.write_bytes(SEED.encode())
    paper.write_bytes(PAPER.encode())

    versions = [PAPER.replace(EDIT, phrase) for phrase in EDITS]
    partial = versions[-1].replace("\n", "\n" + PREAMBLE, 1)
    external = partial.replace("下界的情形类似。", "同理可得下界取等的条件。")
    scenario = dict(versions=versions, edits=EDITS, reading=READING, partial=partial, external=external)
    dependencies = {}
    if opts.reliability:
        scenario.update(study=STUDY)
        (out / "part.tex").write_bytes(b"\\section{Original}\n")
        (out / "part-race.tex").write_bytes(b"\\section{Original}\n")

    def study_files(word, level):
        if not opts.reliability:
            return
        dependencies.update({
            "study.tex": STUDY.replace("Historical", word).encode(),
            "chapter.tex": f"{word} chapter\n".encode(),
            "sample.png": sample_image(level),
            "works.bbl": (r"\begin{thebibliography}{1}\bibitem{known}" + word
                          + r" bibliography\end{thebibliography}").encode(),
        })
        for name, data in dependencies.items():
            (out / name).write_bytes(data)

    def originals(expected):
        require(seed.read_bytes() == SEED.encode(), "Seed was modified")
        require(paper.read_bytes() == expected.encode(), "Unexpected manuscript bytes")
        for name, data in dependencies.items():
            require((out / name).read_bytes() == data, f"Changed dependency: {name}")
        require(not list(out.glob("snapshot.*")), "History preview escaped the private directory")

    desktop_id = uuid.uuid4()

    def visit(mode, before, after, required, captures):
        originals(before)
        (out / "STAGE_MODE.json").write_text(json.dumps(dict(scenario, mode=mode)), encoding="utf-8")
        rc = launch_in_hidden_desktop(app / "TeXline-v2.exe", seed, out, profile, app, timeout_s=180, desktop_id=desktop_id)
        report = out / f"stage-{mode}.json"
        data = json.loads(report.read_text(encoding="utf-8-sig")) if report.is_file() else {}
        checks = data.get("checks", {})
        failed = sorted(k for k in set(checks).union(required) if checks.get(k) is not True)
        errors = data.get("errors", [])
        print(mode, "rc", rc, "checks", len(checks), "failed", failed, "errors", errors, flush=True)
        originals(after)
        require(not rc and not failed and not errors, f"Failed {mode}, see {report}")
        for capture in captures:
            with (out / f"stage-{capture}.png").open("rb") as png:
                require(png.read(8) == b"\x89PNG\r\n\x1a\n", f"Missing PNG capture {capture}")

    study_files("Historical", 0)
    visit("write", PAPER, versions[-1], {"threeVersions", "editJump", "pinned", "readingPosition"}, ["pinned"])
    # External change only between processes, after verifying the editor's last save.
    paper.write_bytes(external.encode())
    study_files("Current", 180)
    extended = {"dirtyRestore", "dirtyUndo", "staleRestore", "staleUndo", "raceStores", "staleClear", "firstClear",
                "draftFork", "draftStaleDelete", "previewBoundaries", "previewCancel", "previewCanvas", "previewRelease",
                "clearedDuringRestore", "historicalStudy", "attributionOpen", "switchDuringSave", "saveAttribution",
                "saveAsCopy", "saveAsAttribution", "saveConflict", "restoreConflictOpen", "restoreConflict"} if opts.reliability else set()
    visit("read", external, external, {
        "resume", "shiftedCursor", "visibleCursor", "shiftedEdit", "pinRestored", "history", "slider",
        "partialRestore", "visibleRestore", "comparison", "unchangedDisk", "undo", "selectedLine",
        "confirmEntire", "entireRestore", "entireUndo", "escape", "confirmClear", "cleared", "disabled",
    } | extended, ["resume", "timeline", "comparison", "restored"] + (["pdf"] if opts.reliability else []))
    if opts.reliability:
        require(not list(profile.rglob("history-{*}")), "Historical TeX directory retained after exit")
        require((out / "part.tex").read_bytes() == b"\\section{Saved}\n", "Incorrect inactive file")
        require((out / "part-copy.tex").read_bytes() == b"\\section{External}\n", "External edit was overwritten")
        require((out / "part-race.tex").read_bytes() == b"\\section{External}\n", "Restore overwrote external edit")
        print("PASS original bytes, current project dependencies, no retained history build", flush=True)


if __name__ == "__main__":
    main()
