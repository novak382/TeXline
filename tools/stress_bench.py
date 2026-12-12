"""TeXline Book-Scale Multi-Angle Hidden-Desktop Stress Benchmark Runner.

Generates extreme book-scale fixtures strictly outside the repo (--out-dir),
compiles a real 150-page LaTeX book PDF, launches TeXline-v2.exe inside an
isolated hidden Win32 desktop with a private --user-data-dir, and prints
measured performance telemetry across all 6 stress angles.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes
from pathlib import Path


def generate_fixtures(base: Path) -> dict[str, str]:
    fixtures = base / "fixtures"
    fixtures.mkdir(parents=True, exist_ok=True)

    # 1. 50,000-line (~3.5 MB) Mega-Book with 500 sections, 1,000 theorems, 3,000 labels, 1,000 search tokens
    book_lines = [
        "% !TEX program = pdflatex",
        "\\documentclass[11pt]{book}",
        "\\usepackage{amsmath,amssymb,amsthm}",
        "\\newcommand{\\ip}[2]{\\langle #1, #2 \\rangle}",
        "\\DeclareMathOperator{\\Spec}{Spec}",
        "\\newtheorem{theorem}{Theorem}[chapter]",
        "\\begin{document}",
        "\\title{Extreme Book-Scale Stress Manuscript}",
        "\\maketitle",
    ]
    for sec in range(1, 501):
        if sec % 25 == 1:
            book_lines.append(f"\\chapter{{Part {(sec - 1) // 25 + 1}: Spectral Foundations}}")
        book_lines.append(f"\\section{{Section {sec}: Asymptotic Operator Analysis}}\\label{{sec:s{sec}}}")
        for k in range(2):
            tid = (sec - 1) * 2 + k + 1
            book_lines.append(f"\\begin{{theorem}}[Bound {tid}]\\label{{thm:t{tid}}}")
            book_lines.append(
                f"For sparse random graphs with degree $d_{{{tid}}} > 2$, the non-backtracking spectrum satisfies "
                f"$|\\lambda_2(B)| \\le \\sqrt{{\\rho(B)}} + o_\\mathbb{{P}}(1)$ with STRESS_TOKEN_ALPHA marker."
            )
            book_lines.append("\\begin{equation}\\label{eq:e" + str(tid) + "}")
            book_lines.append(f"  \\det(I - u B_{{{tid}}}) = (1 - u^2)^{{m-n}} \\det(I - u A + u^2(D - I)).")
            book_lines.append("\\end{equation}")
            book_lines.append("\\end{theorem}")
            # Pad ~42 prose lines per theorem block -> ~50,000 total lines
            for p in range(42):
                book_lines.append(
                    f"Paragraph line {p + 1} of block {tid}: analyzing resolvent expansion $R(z) = (zI - A)^{{-1}}$ "
                    f"and eigenvector delocalization in high-dimensional random matrix ensembles with local law precision."
                )
            book_lines.append("")
    book_lines.append("\\end{document}")
    book_50k = fixtures / "book_50k.tex"
    book_50k.write_text("\n".join(book_lines) + "\n", encoding="utf-8")

    # 2. 20,000-char single unwrapped paragraph + heavy math
    unit = "Analyzing spectral gap bounds $\\ip{u}{v} = \\sum_{i=1}^n u_i v_i$ and $\\Spec(B)$ in sparse networks. "
    single_20k = fixtures / "single_line_20k.tex"
    single_20k.write_text(
        "\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n"
        + (unit * 210)
        + "\n\\end{document}\n",
        encoding="utf-8",
    )

    # 3. Multi-file book: 15 \input chapters + 1,500-entry references.bib
    multi_dir = fixtures / "multi_book"
    multi_dir.mkdir(parents=True, exist_ok=True)
    chap_dir = multi_dir / "chapters"
    chap_dir.mkdir(parents=True, exist_ok=True)
    master_lines = [
        "\\documentclass[11pt]{book}",
        "\\usepackage{amsmath,amssymb,amsthm}",
        "\\newtheorem{theorem}{Theorem}",
        "\\begin{document}",
    ]
    for c in range(1, 16):
        ch_file = chap_dir / f"ch{c:02d}.tex"
        ch_body = [f"\\chapter{{Chapter {c}}}\\label{{ch:{c}}}"]
        for s in range(1, 6):
            ch_body.append(f"\\section{{Topic {c}.{s}}}\\label{{sec:{c}_{s}}}")
            ch_body.append(f"\\begin{{theorem}}[Result {c}.{s}]\\label{{thm:{c}_{s}}}")
            ch_body.append(f"Consider $x_{{{c},{s}}} \\in \\mathbb{{R}}^n$ citing \\cite{{ref{c * 50 + s}}}.")
            ch_body.append("\\end{theorem}")
            ch_body.extend([f"Detailed mathematical exposition line {j} for chapter {c} section {s}." for j in range(1, 15)])
        ch_file.write_text("\n".join(ch_body) + "\n", encoding="utf-8")
        master_lines.append(f"\\input{{chapters/ch{c:02d}}}")
    master_lines.extend(["\\bibliography{references}", "\\end{document}"])
    multi_master = multi_dir / "multi_book.tex"
    multi_master.write_text("\n".join(master_lines) + "\n", encoding="utf-8")

    bib_entries = [
        f"@article{{ref{i},\n  author = {{Author {i}, First}},\n  title = {{Spectral Theory Monograph Entry {i}}},\n  journal = {{Annals of Probability}},\n  year = {{{1980 + (i % 46)}}}\n}}"
        for i in range(1, 1501)
    ]
    (multi_dir / "references.bib").write_text("\n\n".join(bib_entries) + "\n", encoding="utf-8")

    # 4. Real 150-page compiled book PDF via fast pdflatex
    pdf_dir = fixtures / "pdf_150p"
    pdf_dir.mkdir(parents=True, exist_ok=True)
    pdf_tex = pdf_dir / "book_150p.tex"
    pdf_src = [
        "\\documentclass[11pt]{article}",
        "\\usepackage[margin=1in]{geometry}",
        "\\usepackage{amsmath,amssymb}",
        "\\begin{document}",
    ]
    for p in range(1, 151):
        pdf_src.append(f"\\section*{{Page {p}: Book-Scale Virtualization Stress}}")
        pdf_src.append(
            f"This is page {p} of the 150-page real compiled TeX book fixture. "
            f"We verify authentic Computer Modern typography and bounded GPU canvas memory."
        )
        pdf_src.append(f"\\[ \\det(I - u B_{{{p}}}) = (1 - u^2)^{{m-n}} \\det\\!\\bigl(I - u A + u^2(D - I)\\bigr). \\]")
        pdf_src.append(
            "In sparse stochastic block models, the non-backtracking matrix isolates informative eigenvalues "
            "outside the bulk radius $\\sqrt{\\rho(B)}$ with exact spectral threshold."
        )
        if p < 150:
            pdf_src.append("\\newpage")
    pdf_src.append("\\end{document}")
    pdf_tex.write_text("\n".join(pdf_src) + "\n", encoding="utf-8")

    pdflatex = shutil.which("pdflatex") or r"C:\texlive\2023\bin\windows\pdflatex.exe"
    if not Path(pdflatex).is_file():
        raise FileNotFoundError(f"pdflatex not found: {pdflatex}")
    t0 = time.perf_counter()
    cp = subprocess.run(
        [pdflatex, "-interaction=nonstopmode", "-draftmode=0", pdf_tex.name],
        cwd=str(pdf_dir),
        capture_output=True,
        text=True,
        timeout=120,
    )
    pdf_out = pdf_dir / "book_150p.pdf"
    if cp.returncode != 0 or not pdf_out.is_file():
        raise RuntimeError(f"Failed compiling 150-page book PDF (rc={cp.returncode}):\n{cp.stdout[-1200:]}")
    print(f"Compiled 150-page book PDF in {time.perf_counter() - t0:.2f}s ({pdf_out.stat().st_size:,} bytes)")

    return {
        "book50kTex": str(book_50k),
        "singleLine20kTex": str(single_20k),
        "multiBookTex": str(multi_master),
        "book150pPdf": str(pdf_out),
    }


def launch_in_hidden_desktop(exe: Path, initial_tex: Path, out_dir: Path, udata_dir: Path, cwd: Path, timeout_s: int = 180, *, probe=None) -> int:
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    try:
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        pass

    desk_name = f"TeXlineStress_{os.getpid()}"
    h_desk = user32.CreateDesktopW(desk_name, None, None, 0, 0x000F01FF, None)
    if not h_desk:
        raise RuntimeError("CreateDesktopW failed")

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR), ("lpTitle", wintypes.LPWSTR),
            ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD),
            ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD),
            ("dwXCountChars", wintypes.DWORD), ("dwYCountChars", wintypes.DWORD),
            ("dwFillAttribute", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
            ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.c_void_p), ("hStdInput", wintypes.HANDLE),
            ("hStdOutput", wintypes.HANDLE), ("hStdError", wintypes.HANDLE),
        ]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE),
            ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD),
        ]

    si = STARTUPINFOW()
    si.cb = ctypes.sizeof(STARTUPINFOW)
    si.lpDesktop = desk_name
    pi = PROCESS_INFORMATION()
    cmd = f'"{exe}" "{initial_tex}" --allow-capture --verify-dir "{out_dir}" --user-data-dir "{udata_dir}"'
    buf = ctypes.create_unicode_buffer(cmd)

    ok = kernel32.CreateProcessW(
        None, buf, None, None, False, 0, None, str(cwd), ctypes.byref(si), ctypes.byref(pi)
    )
    if not ok:
        err = kernel32.GetLastError()
        user32.CloseDesktop(h_desk)
        raise RuntimeError(f"CreateProcessW failed with error {err}")

    try:
        if probe:
            probe(h_desk, pi.dwProcessId)
        wait_res = kernel32.WaitForSingleObject(pi.hProcess, timeout_s * 1000)
        if wait_res != 0:
            kernel32.TerminateProcess(pi.hProcess, 124)
            return 124
        code = wintypes.DWORD(1)
        kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(code))
        return int(code.value)
    finally:
        kernel32.CloseHandle(pi.hThread)
        kernel32.CloseHandle(pi.hProcess)
        user32.CloseDesktop(h_desk)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", default=r"release\TeXline-v2.exe")
    ap.add_argument("--out-dir", default=str(Path(tempfile.gettempdir()) / "texline-stress-v280"))
    args = ap.parse_args()

    exe = Path(args.exe).resolve()
    if not exe.is_file():
        print(f"Executable not found: {exe}", file=sys.stderr)
        return 2

    base = Path(args.out_dir).resolve()
    if base.exists():
        shutil.rmtree(base)
    out_dir = base / "out"
    udata_dir = base / "udata"
    out_dir.mkdir(parents=True, exist_ok=True)
    udata_dir.mkdir(parents=True, exist_ok=True)

    cfg = generate_fixtures(base)
    (out_dir / "STRESS_MODE.json").write_text(json.dumps(cfg, indent=2), encoding="utf-8")

    t0 = time.perf_counter()
    rc = launch_in_hidden_desktop(exe, Path(cfg["singleLine20kTex"]), out_dir, udata_dir, exe.parent)
    elapsed = time.perf_counter() - t0
    report_path = out_dir / "stress_report.json"
    print(f"Hidden-desktop stress run finished rc={rc} in {elapsed:.1f}s")
    if not report_path.is_file():
        print("stress_report.json not produced", file=sys.stderr)
        return 1
    data = json.loads(report_path.read_text(encoding="utf-8"))
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0 if (rc == 0 and data.get("allPassed")) else 1


if __name__ == "__main__":
    raise SystemExit(main())
