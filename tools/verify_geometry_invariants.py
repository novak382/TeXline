#!/usr/bin/env python3
"""Hidden-Desktop Geometric & Visual Invariant Gate for TeXline.

Runs a disposable copy of `release/TeXline-v2.exe` inside an isolated hidden Win32
desktop with a private `--user-data-dir`, asserting four mechanical visual invariants:
  1. Topbar icon-button uniformity (size, radius, alignment, zero plastic borders)
  2. PDF `fitContent` zero-clipping & symmetric centering (`>= 8px` margins, no horiz scrollbar)
  3. 6-scene bilingual (zh + en) vector onboarding zero `<text>` overflow & zero overlap
  4. Inline tabs, footer, 60/2,000-row outline geometry and reuse, SyncTeX optics and Focus Mode

Also captures PNG screenshots (Light Classic, Dark Obsidian, Paper Sepia, Settings,
Onboarding zh/en) for visual inspection without touching any user files or foreground windows.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from stress_bench import launch_in_hidden_desktop  # noqa: E402


SAMPLE_TEX = r"""% !TEX program = pdflatex
\documentclass[11pt]{article}
\usepackage[margin=1.1in]{geometry}
\usepackage{amsmath,amssymb,booktabs}
\begin{document}
\section*{Spectral Radius Bound and Table Geometry Check}
Consider the non-backtracking matrix $B$ of a sparse random graph with adjacency matrix $A$ and degree matrix $D$.
\par\noindent By the Ihara--Bass determinant identity,
\begin{equation}\label{eq:ihara}
  \det(I - u B) = (1 - u^2)^{m - n} \det\!\bigl(I - u A + u^2 (D - I)\bigr), \qquad |\lambda_2(B)| \le \sqrt{\rho(B)} + O_{\mathbb{P}}(n^{-1/3}).
\end{equation}

\begin{table}[h]
\centering
\begin{tabular}{@{}lccc@{}}
\toprule
Ensemble & Bulk Radius & Leading Outlier & Concentration Rate \\
\midrule
Erd\H{o}s--R\'enyi $G(n, d/n)$ & $\sqrt{d}$ & $d + O_{\mathbb{P}}(1)$ & $O_{\mathbb{P}}(n^{-1/3})$ \\
Symmetric SBM $(a, b)$ & $\sqrt{(a+b)/2}$ & $(a-b)/2$ & $O_{\mathbb{P}}(n^{-1/3})$ \\
Regular Graph $G_{n,d}$ & $\sqrt{d-1}$ & $d$ & $O_{\mathbb{P}}(\log^{-1} n)$ \\
\bottomrule
\end{tabular}
\end{table}
\end{document}
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", default=str(ROOT / "release" / "TeXline-v2.exe"))
    ap.add_argument("--out-dir", default=str(Path(tempfile.gettempdir()) / "texline-geometry-invariants"))
    ap.add_argument("--screenshots-dir", default="")
    ap.add_argument("--timeout", type=int, default=150)
    args = ap.parse_args()

    src_exe = Path(args.exe).resolve()
    if not src_exe.is_file():
        print(f"Executable not found: {src_exe}", file=sys.stderr)
        return 2
    src_release = src_exe.parent
    src_dist = src_release / "dist"
    src_loader = src_release / "WebView2Loader.dll"
    if not src_dist.is_dir() or not src_loader.is_file():
        print("Missing release/dist or release/WebView2Loader.dll — run build_native.py first", file=sys.stderr)
        return 2

    base = Path(args.out_dir).resolve()
    if base.exists():
        shutil.rmtree(base)
    app_copy = base / "app"
    work_dir = base / "work"
    out_dir = base / "out"
    udata_dir = base / "udata"
    for d in (app_copy, work_dir, out_dir, udata_dir):
        d.mkdir(parents=True, exist_ok=True)

    # Copy release artifacts into isolated disposable directory
    exe_copy = app_copy / "TeXline-v2.exe"
    shutil.copy2(src_exe, exe_copy)
    shutil.copy2(src_loader, app_copy / "WebView2Loader.dll")
    shutil.copytree(src_dist, app_copy / "dist")

    tex_path = work_dir / "geometry_sample.tex"
    # Keep the real SyncTeX target on line 137 without adding any ink to the PDF.
    sample = SAMPLE_TEX.replace(r"\documentclass", "\n" * 129 + r"\documentclass", 1)
    assert "By the Ihara--Bass" in sample.splitlines()[136]
    tex_path.write_text(sample, encoding="utf-8")
    (out_dir / "GEOMETRY_INVARIANTS_MODE.json").write_text(json.dumps({"enabled": True}), encoding="utf-8")

    t0 = time.perf_counter()
    rc = launch_in_hidden_desktop(exe_copy, tex_path, out_dir, udata_dir, app_copy, timeout_s=args.timeout)
    elapsed = time.perf_counter() - t0
    report_path = out_dir / "geometry_invariants_report.json"
    print(f"Hidden-desktop geometry run finished rc={rc} in {elapsed:.1f}s")

    if not report_path.is_file():
        print("FAIL: geometry_invariants_report.json was not produced", file=sys.stderr)
        return 1

    report = json.loads(report_path.read_text(encoding="utf-8"))
    if args.screenshots_dir:
        dst_shots = Path(args.screenshots_dir).resolve()
        dst_shots.mkdir(parents=True, exist_ok=True)
        for png in sorted(out_dir.glob("geo_*.png")):
            shutil.copy2(png, dst_shots / png.name)
        shutil.copy2(report_path, dst_shots / report_path.name)

    invs = report.get("invariants", {})
    for key in ("topbarUniformity", "pdfFitContentZeroClipping", "onboardingVectorGeometry", "uxCraft"):
        item = invs.get(key, {})
        status = "PASS" if item.get("ok") else "FAIL"
        print(f"  [{status}] {key}: {json.dumps(item, ensure_ascii=False)[:220]}")

    craft = invs.get("uxCraft", {})
    required = (
        "tabs", "footer", "underscore", "highlightOff", "numbersOff", "sync", "focus",
        "modalExit", "modalRemoved", "findExit", "findReverse", "findGone", "findReduced", "findIme",
        "tabGlide", "tabReuse", "tabReverse", "tabSettled", "railMove", "choiceMove", "choiceReduced",
        "filterOpen", "filterIme", "filterClose",
        "settingsStable", "settingsSwatch", "composition", "chatReading",
        "replaceGrow", "replaceReverse", "bubbleReduced", "dockGrow", "dockContract", "messageGrow",
        "reduced", "inverse", "cleanup", "live", "revert", "virtual", "expand",
        "sidebarNonVirtNoSquash", "sidebarVirtualNoSquash", "sidebarNoopSkip", "sidebarScrolled", "sidebarEllipsis",
        "opticalForward", "opticalInverse", "opticalFocus", "opticalCancel", "opticalTimeout",
    )
    failed = [key for key in required if craft.get(key) is not True]
    shot = out_dir / "geo_sync.png"
    if not shot.is_file() or shot.stat().st_size < 1024:
        failed.append(shot.name)
    print(f"  uxCraft {len(required)} required checks, render median {craft.get('renderMedianMs')} ms")
    if failed:
        print(f"  Missing or failed: {', '.join(failed)}", file=sys.stderr)

    if report.get("error"):
        print(f"  [ERROR] {report['error']}", file=sys.stderr)

    if failed or not report.get("allPassed"):
        print("\nGEOMETRY INVARIANTS FAILED", file=sys.stderr)
        print(json.dumps(report, indent=2, ensure_ascii=False), file=sys.stderr)
        return 1

    print("\nGEOMETRY INVARIANTS PASSED (4/4)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
