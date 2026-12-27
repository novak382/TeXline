"""Verify precompiled paper_map_samples projects using an isolated Windows WebView2 host."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from hidden_desktop import launch_in_hidden_desktop


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def samples_from(root, only):
    items = json.loads((root / "manifest.json").read_text(encoding="utf-8-sig"))
    selected, ids = [], set()
    for item in items:
        name = item["id"]
        if only and name not in only:
            continue
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", name) or name.lower() in ids:
            raise ValueError(f"Invalid sample ID {name}")
        ids.add(name.lower())
        if item["level"] not in ("relations", "overview") or item["lang"] not in ("zh", "en"):
            raise ValueError(f"Invalid level or language for {name}")
        source = root / name / "main.tex"
        if source.resolve() != source or Path(item["file"]).resolve() != source:
            raise ValueError(f"Expected isolated fixture {source}")
        for path in [source, source.with_suffix(".pdf"), source.with_suffix(".synctex.gz")]:
            if path.resolve() != path or not path.is_file() or not path.stat().st_size:
                raise ValueError(f"Missing fixture or compiled output {path}")
        selected.append({**item, "file": str(source)})
    if not 1 <= len(selected) <= 100 or only and len(selected) != len(only):
        raise ValueError("Expected one to one hundred known sample IDs")
    return selected


def assets(sample):
    root = Path(sample["file"]).parent
    for entry in root.rglob("*"):
        if entry.resolve() != entry:
            raise ValueError(f"Unexpected redirected asset {entry}")
        if (entry.is_file() and not any(s.startswith(".") for s in entry.relative_to(root).parts)
                and entry.suffix.lower() in {
                    ".tex", ".bib", ".cls", ".sty", ".pdf", ".png", ".jpeg", ".jpg",
                    ".bmp", ".webp", ".eps", ".svg", ".dat", ".tsv", ".csv", ".tikz", ".bst",
                }):
            yield entry


def package(root, report, samples):
    entries = []
    errors = report["errors"]
    for sample in samples:
        name = sample["id"]
        info = report["cases"].get(name, {})
        scenes = info.get("scenes", {})
        if set(scenes) != {"overview", "relations"}:
            errors.append(f"{name} missing captures")
            continue
        item = {k: sample[k] for k in ("id", "title", "field", "kind", "lang", "level")}
        for level in ("overview", "relations"):
            image = root / "shots" / f"{name}-{level}.png"
            if not image.is_file() or image.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
                errors.append(f"Missing PNG {image.name}")
                continue
            item["image" if level == sample["level"] else "detail"] = image.relative_to(root).as_posix()
        if "image" not in item or "detail" not in item:
            continue
        directory = root / "samples" / name
        for path in assets(sample):
            copy = directory / path.relative_to(Path(sample["file"]).parent)
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, copy)
        item["source"] = f"samples/{name}/main.tex"
        item["pdf"] = f"samples/{name}/main.pdf"
        entries.append(item)
    save(root / "gallery.json", entries)
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--samples", type=Path, required=True, help="Generated projects with sibling PDFs and SyncTeX")
    parser.add_argument("--out-dir", type=Path, help="New directory for gallery and verification evidence")
    parser.add_argument("--only", nargs="+", help="Subset of fixture IDs")
    parser.add_argument("--width", type=int, default=1680)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--dark", action="store_true")
    args = parser.parse_args()
    if not 360 <= args.width <= 7680 or not 350 <= args.height <= 4320:
        parser.error("Unexpected window dimensions")
    samples = samples_from(args.samples.resolve(), args.only)
    root = args.out_dir.resolve() if args.out_dir else Path(tempfile.mkdtemp(prefix="texline-map-gallery-"))
    if root.is_relative_to(args.samples.resolve()) or root.is_relative_to(args.release.resolve()):
        parser.error("Choose an output directory separate from the samples and release")
    if args.out_dir:
        root.mkdir(parents=True, exist_ok=False)
    print(root, flush=True)
    app, out, profile = root / "app", root / "shots", root / "profile"
    for folder in (app, out, profile):
        folder.mkdir()
    for file in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(args.release / file, app / file)
    shutil.copytree(args.release / "dist", app / "dist")
    save(out / "PAPER_MAP_MODE.json", {"gallery": True, "samples": samples, "dark": args.dark,
                                       "width": args.width, "height": args.height})
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    before = {path: digest(path) for item in samples for path in assets(item)}
    run_errors = []
    try:
        rc = launch_in_hidden_desktop(app / "TeXline-v2.exe", Path(samples[0]["file"]), out, profile, app,
                                      timeout_s=60 + 35 * len(samples))
        if rc:
            run_errors.append(f"Exit code {rc}")
    except (OSError, TimeoutError) as exc:
        run_errors.append(str(exc))
    result = out / "gallery-run.json"
    report = json.loads(result.read_text(encoding="utf-8-sig")) if result.exists() else {
        "complete": False, "cases": {}, "errors": ["No gallery report"] }
    report["errors"].extend(run_errors)
    report["hostSha256"] = digest(app / "TeXline-v2.exe")
    report["frontendSha256"] = digest(app / "dist" / "index.html")
    report["changed"] = [str(p) for p, expected in before.items() if not p.is_file() or digest(p) != expected]
    if report["changed"]:
        report["errors"].append("Fixture modified")
    entries = package(root, report, samples)
    report["passed"] = not report["errors"] and report["complete"] and len(entries) == len(samples)
    save(root / "report.json", report)
    print(f"{len(entries)}/{len(samples)} samples, {len(entries)*2} captures, {len(report['errors'])} errors")
    for error in report["errors"]:
        print(error)
    return int(not report["passed"])


if __name__ == "__main__":
    raise SystemExit(main())
