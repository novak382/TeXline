"""Exercise a disposable Chinese Beamer deck on a private Win32 desktop."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import time

from hidden_desktop import launch_in_hidden_desktop


def deck_files(work):
    paths = (work / "talk.tex", work / "talk.pdf", work / ".texline-cache" / "talk.pdf")
    return {str(path.relative_to(work)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in paths if path.is_file()}


def memory_probe(out: Path, timeout: float, digests=None):
    """Sample the isolated process tree only. Keep failed/partial traces."""
    from verify_performance import Memory
    import ctypes as c
    from ctypes import wintypes as w

    class MemoryStatus(c.Structure):
        _fields_ = [("size", w.DWORD), ("load", w.DWORD), ("total", c.c_uint64),
                    ("available", c.c_uint64), ("remaining", c.c_uint64 * 5)]

    def collect(desktop, pid):
        memory = Memory()
        kernel = memory.kernel
        process = kernel.OpenProcess(0x100000, False, pid)
        if not process:
            raise c.WinError(c.get_last_error())
        start = time.monotonic()
        current = 'compile'
        status = MemoryStatus(size=c.sizeof(MemoryStatus))
        try:
            with (out / 'memory.jsonl').open('x', encoding='utf-8') as trace:
                while time.monotonic() - start < timeout:
                    wait = kernel.WaitForSingleObject(w.HANDLE(process), 150)
                    if wait == 0:
                        return
                    if wait != 258:
                        raise c.WinError(c.get_last_error())
                    try:
                        current = (out / 'phase.txt').read_text(encoding='utf-8-sig').strip() or current
                    except (PermissionError, FileNotFoundError):
                        pass
                    if digests is not None and not digests and current != 'compile':
                        digests.update(deck_files(out.parent / "work"))
                    available = round(status.available / 2**20) if kernel.GlobalMemoryStatusEx(c.byref(status)) else None
                    trace.write(json.dumps(dict(timeMs=round(1000 * (time.monotonic() - start)),
                                                phase=current, availableMiB=available, **memory.sample(pid))) + '\n')
                    trace.flush()
        finally:
            kernel.CloseHandle(w.HANDLE(process))
    return collect


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--out-dir", type=Path)
    args.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    args.add_argument("--speed", action="store_true", help="Measure actual editor edits through the WebView2 slide canvas")
    args.add_argument("--resume", action="store_true", help="Measure true XeTeX preview after 12 s and 40 s reading pauses and wait for expiry")
    args.add_argument("--sample", action="store_true", help="Record private commit and working set in out/memory.jsonl")
    opts = args.parse_args()
    opts.speed |= opts.resume
    root = opts.out_dir.resolve() if opts.out_dir else Path(tempfile.mkdtemp(prefix="texline-beamer-"))
    root.mkdir(parents=True, exist_ok=True)
    app, user, out, work = [root / x for x in ("app", "profile", "out", "work")]
    for folder in (app, user, out, work):
        folder.mkdir()
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "agent.json")
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(opts.release / name, app / name)
    shutil.copytree(opts.release / "dist", app / "dist")
    tex = work / "talk.tex"
    deck = r"""% !TEX program = xelatex
\documentclass[aspectratio=169,fontset=fandol]{ctexbeamer}
\setbeamertemplate{navigation symbols}{}
\title{谱方法与%
矩阵分析}
\author{TeXline}
\begin{document}
\begin{frame}[label=cover]
  \titlepage
\end{frame}
\section{矩阵分析}
\begin{frame}{谱分解}
  \begin{itemize}
    \item<+-> 设 $A$ 为实对称矩阵
    \item<+-> 存在正交矩阵 $Q$
    \item<+-> $A=Q\Lambda Q^\top$
  \end{itemize}
  \note<2>[item]{解释第二步} % keep
\end{frame}
\begin{frame}{谱范数}
  \[ \|A\|_2=\max_{1\le i\le n}|\lambda_i(A)| \]
\end{frame}
"""
    deck += "\\frame{\\frametitle{示例 4}\n  $x_4$\n}\n"
    for i in range(5, 36):
        deck += "\\begin{frame}{示例 " + str(i) + "}\n  $x_{" + str(i) + "}$\n\\end{frame}\n"
    deck += "\\appendix\n\\againframe{cover}\n\\end{document}\n"
    tex.write_text(deck, encoding="utf-8")
    original_bytes = tex.read_bytes()
    (out / "BEAMER_MODE.json").write_text("{}", encoding="utf-8")
    if opts.speed:
        (out / "BEAMER_SPEED.json").write_text('{"resume":true}' if opts.resume else "{}", encoding="utf-8")
    prior = out / "talk-projection.pdf"
    prior.write_bytes(b"preserve-existing-export")
    digests = {}
    rc = launch_in_hidden_desktop(app / "TeXline-v2.exe", tex, out, user, app, timeout_s=240,
                                  probe=memory_probe(out, 240, digests) if opts.sample else None)
    report = json.loads((out / "beamer.json").read_text(encoding="utf-8"))
    if opts.speed:
        report["checks"]["originalKept"] = tex.read_bytes() == original_bytes
        minimum = 24 if opts.resume else 22
        if opts.sample:
            report["beforeProof"] = digests
            report["afterProof"] = deck_files(work)
            report["checks"]["publishedPdfUnchanged"] = len(digests) == 3 and digests == report["afterProof"]
            minimum += 1
    else:
        report["checks"]["keptExisting"] = prior.read_bytes() == b"preserve-existing-export"
        for name in ("talk-projection (2).pdf", "talk-speaker.pdf"):
            path = out / name
            report["checks"][name] = path.is_file() and path.read_bytes().startswith(b"%PDF")
        minimum = 56
    (out / "beamer.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(root, "rc", rc, json.dumps(report, ensure_ascii=False))
    checks = report["checks"]
    return int(rc != 0 or "error" in report or len(checks) < minimum or not all(checks.values()))


if __name__ == "__main__":
    raise SystemExit(main())
