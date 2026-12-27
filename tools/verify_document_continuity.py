"""Run editor sync and PDF reading checks in disposable Win32 desktops."""
import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile

from hidden_desktop import launch_in_hidden_desktop


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    args.add_argument("--out-dir", type=Path)
    args.add_argument("--stability-only", action="store_true")
    opts = args.parse_args()
    root = opts.out_dir.resolve() if opts.out_dir else Path(tempfile.mkdtemp(prefix="texline-reading-"))
    if opts.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    app = root / "app"
    app.mkdir()
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(opts.release / name, app / name)
    shutil.copytree(opts.release / "dist", app / "dist")
    failed = False
    for mode, name, minimum in (("STABILITY_MODE", "stability", 48), ("PDF_READING_MODE", "reading", 12)):
        if opts.stability_only and name != "stability":
            continue
        work = root / name
        out = work / "out"
        out.mkdir(parents=True)
        profile = work / "profile"
        profile.mkdir()
        os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(work / "local-agent.json")
        tex = work / "source.tex"
        tex.write_text(r"\documentclass{article}\begin{document}test\end{document}", encoding="utf-8")
        if name == "stability":
            source = ("% 脚注 𝛼\r\n" + r"A & 12 \\[4pt]" + "\n" + r"B & 13 \\" + "\r尾\r\n").encode("utf-8-sig")
            fixtures = {
                "source-mixed.tex": source,
                "source-legacy.tex": "博士论文".encode("gbk"),
                "source-utf16.tex": "标题".encode("utf-16"),
                "source-truncated.tex": b"paragraph\n\xe6\x96",
                "source-ref.bib": b"@book{x}\r\n",
            }
            for f, data in fixtures.items():
                (out / f).write_bytes(data)
        (out / f"{mode}.json").write_text("{}", encoding="utf-8")
        rc = launch_in_hidden_desktop(app / "TeXline-v2.exe", tex, out, profile, app, timeout_s=190)
        path = out / f"{name}-report.json"
        report = json.loads(path.read_text(encoding="utf-8-sig")) if path.is_file() else {}
        checks = report.get("checks", report)
        errors = [k for k, v in checks.items() if v is not True]
        if name == "stability":
            expected = {**fixtures, "source-mixed.tex": source.replace(b"12", b"12.50"),
                        "source-clone.tex": "旁路更新\n".encode("utf-8")}
            byte_checks = {f: (out / f).is_file() and (out / f).read_bytes() == data for f, data in expected.items()}
            byte_checks["no staging files"] = not any(out.glob("source-*.texline.*"))
            (out / "bytes-report.json").write_text(json.dumps(byte_checks, indent=2), encoding="utf-8")
            print("bytes", byte_checks, flush=True)
            errors.extend(f for f, ok in byte_checks.items() if not ok)
        print(name, "rc", rc, "checks", len(checks), "failed", errors, report.get("error", ""), flush=True)
        failed |= rc != 0 or len(checks) < minimum or bool(errors) or "error" in report
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
