"""Run a synthetic TeXline workload on an isolated Windows desktop."""
import argparse
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

from hidden_desktop import launch_in_hidden_desktop


def fixtures(out, cfg):
    def put(name, text):
        (out / name).write_text(text, encoding="utf-8", newline="")

    put("seed.tex", "% TeXline benchmark\n")
    put("agent.tex", "agent 0/0\n")
    with (out / "draft.tex").open("w", encoding="utf-8", newline="") as draft:
        draft.write("\\documentclass{ctexart}\\begin{document}\n")
        for i in range(1, cfg["lines"] - 1):
            if i % 400 == 0:
                draft.write(f"\\section{{第 {i} 节}}\\label{{sec:{i}}}\n")
            else:
                draft.write(f"第 {i} 行中文稿件，考虑实对称矩阵 $A=Q\\Lambda Q^\\top$ 的谱分解\n")
        draft.write("\\end{document}")
    master = ["\\documentclass{article}", "\\begin{document}"]
    page = 0
    for chapter in range(cfg["chapters"]):
        name = f"leaf{chapter+1:03}.tex"
        master.append("\\input{" + name + "}")
        lines = [f"\\section{{Chapter {chapter+1}}}"]
        count, rest = divmod(cfg["pages"], cfg["chapters"])
        for _ in range(count + int(chapter < rest)):
            page += 1
            lines.extend([f"Page {page} of {cfg['pages']}.", r"\[ A = Q\Lambda Q^\top \]"])
            if page == cfg["pages"]:
                lines.append("PaperEndMarker")
            lines.append("\\clearpage")
        put(name, "\n".join(lines) + "\n")
    put("paper.tex", "\n".join(master) + "\n\\end{document}\n")
    put("PERFORMANCE_MODE.json", json.dumps(cfg))


def digests(out):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in out.glob("*.tex") if p.name != "agent.tex"}


class Entry(c.Structure):
    _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
                ("heap", c.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                ("name", w.WCHAR * 260)]


class Counters(c.Structure):
    _fields_ = [("size", w.DWORD), ("faults", w.DWORD)] + [
        (field, c.c_size_t) for field in (
            "peakWS", "workingSet", "peakPool", "pool", "peakNonPaged",
            "nonPaged", "pagefile", "peakPagefile", "private")]


class Memory:
    """Only sample the dedicated host and its process tree, including WebView2."""
    def __init__(self):
        k = self.kernel = c.WinDLL("kernel32", use_last_error=True)
        k.CreateToolhelp32Snapshot.restype = k.OpenProcess.restype = w.HANDLE
        k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [w.HANDLE, c.POINTER(Entry)]
        k.CloseHandle.argtypes = [w.HANDLE]
        k.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
        self.read = c.WinDLL("psapi").GetProcessMemoryInfo
        self.read.argtypes = [w.HANDLE, c.POINTER(Counters), w.DWORD]

    def sample(self, root):
        k = self.kernel
        handle = k.CreateToolhelp32Snapshot(2, 0)
        if handle == w.HANDLE(-1).value:
            raise c.WinError(c.get_last_error())
        children = {}
        try:
            entry = Entry(size=c.sizeof(Entry))
            more = k.Process32FirstW(handle, c.byref(entry))
            while more:
                children.setdefault(entry.parent, []).append((entry.pid, entry.name.lower()))
                more = k.Process32NextW(handle, c.byref(entry))
        finally:
            k.CloseHandle(handle)
        queue = [(root, "texline-v2.exe")]
        visited = set()
        private = working = webview = compiler = engines = missing = 0
        compiler_working = webview_working = 0
        breakdown = [] if os.environ.get("TEXLINE_VERIFY_PID_MEMORY") == "1" else None
        for pid, name in queue:
            if pid in visited:
                continue
            visited.add(pid)
            queue.extend(children.get(pid, []))
            handle = k.OpenProcess(0x410, False, pid)
            if not handle:
                missing += 1
                continue
            try:
                counters = Counters(size=c.sizeof(Counters))
                if not self.read(handle, c.byref(counters), counters.size):
                    missing += 1
                    continue
                if breakdown is not None:
                    # Only images and PIDs in the private tree, never command lines or paths.
                    breakdown.append(dict(pid=pid, image=name, privateKiB=counters.private // 1024,
                                          workingSetKiB=counters.workingSet // 1024))
                private += counters.private
                working += counters.workingSet
                if name == "msedgewebview2.exe":
                    webview += counters.private
                    webview_working += counters.workingSet
                if name in ("pdflatex.exe", "xelatex.exe", "xetex.exe", "pdftex.exe", "xdvipdfmx.exe"):
                    compiler += counters.private
                    compiler_working += counters.workingSet
                    engines += 1
            finally:
                k.CloseHandle(handle)
        return dict(privateMiB=round(private / 2**20, 2), workingSetMiB=round(working / 2**20, 2),
                    webviewMiB=round(webview / 2**20, 2), compilerMiB=round(compiler / 2**20, 2),
                    compilerWorkingSetMiB=round(compiler_working / 2**20, 2),
                    webviewWorkingSetMiB=round(webview_working / 2**20, 2),
                    compilerProcesses=engines, sampledProcesses=len(visited) - missing, missing=missing,
                    **({"processes": breakdown} if breakdown is not None else {}))


def percentiles(values):
    values.sort()
    n = len(values)
    if not n:
        return {"count": 0}
    return dict(count=n, p50=values[math.ceil(.50*n) - 1], p95=values[math.ceil(.95*n) - 1],
                p99=values[math.ceil(.99*n) - 1], max=values[-1])


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (FileNotFoundError, PermissionError, json.JSONDecodeError):
        return {}


def signals(cfg):
    # Each transition is published once. Never hold a handle to a file the
    # WebView might replace, or scan the folder as the run grows.
    yield "baseline", 1
    for cycle in range(1, cfg["cycles"] + 1):
        yield "book", cycle
        if cycle == 1:
            yield "compiling", cycle
            yield "compose", cycle
        yield "pdf", cycle
        if cfg.get("diagnostics") and cycle == 1:
            yield "minimize", cycle
        for phase in ("burst", "manuscript", "rest"):
            yield phase, cycle
    if cfg["settleMs"] > 2500:
        yield "settling", cfg["cycles"]
    yield "released", cfg["cycles"]


def observe_minimize(desktop, pid, out):
    """Restore only the verification host's own window on this private desktop."""
    user = c.WinDLL("user32", use_last_error=True)
    started = time.monotonic()
    found = []

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def collect(hwnd, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(owner))
        if owner.value == pid and user.IsWindowVisible(w.HWND(hwnd)) and user.IsIconic(w.HWND(hwnd)):
            found.append(hwnd)
        return True

    while not found:
        if time.monotonic() - started >= 10:
            raise TimeoutError("Did not observe the private host minimized")
        user.EnumDesktopWindows(w.HANDLE(desktop), collect, 0)
        if not found:
            time.sleep(.01)
    minimized = time.monotonic()
    time.sleep(.75)
    found.clear()
    user.EnumDesktopWindows(w.HANDLE(desktop), collect, 0)
    if len(found) != 1 or not user.ShowWindowAsync(w.HWND(found[0]), 9):  # SW_RESTORE
        raise RuntimeError("Expected exactly one minimized verification host")
    while user.IsIconic(w.HWND(found[0])):
        if time.monotonic() - minimized >= 10:
            raise TimeoutError("Private host did not restore")
        time.sleep(.01)
    owner = w.DWORD()
    user.GetWindowThreadProcessId(w.HWND(found[0]), c.byref(owner))
    if owner.value != pid or not user.IsWindowVisible(w.HWND(found[0])):
        raise RuntimeError("Restored host unavailable")
    payload = {"restored": True, "minimizedMs": round((time.monotonic() - minimized) * 1000)}
    with (out / "restored.tmp").open("x", encoding="utf-8") as f:
        json.dump(payload, f)
    (out / "restored.tmp").rename(out / "restored.json")


def drive(root, cfg, samples):
    out = root / "out"
    mem = Memory()
    transitions = signals(cfg)
    period = 1 if cfg["durationMs"] else .25
    limit = 240 + (90 + cfg["restMs"] / 1000) * cfg["cycles"] + (cfg["durationMs"] + cfg["settleMs"]) / 1000

    def observe(_desktop, pid):
        process = mem.kernel.OpenProcess(0x100000, False, pid)
        if not process:
            raise c.WinError(c.get_last_error())
        start = next_sample = time.monotonic()
        previous = ()
        expected = next(transitions)
        revision = "agent 0/0\n"
        try:
            with (root / "memory.jsonl").open("x", encoding="utf-8") as log:
                while True:
                    status = mem.kernel.WaitForSingleObject(process, 100 if cfg["durationMs"] else 25)
                    if status == 0:
                        return
                    if status != 258:
                        raise c.WinError(c.get_last_error())
                    now = time.monotonic()
                    if now - start > limit:
                        raise TimeoutError(f"PID {pid} did not finish, requesting normal close")
                    phase, cycle = previous or ("launch", 0)
                    if expected:
                        info = read_json(out / f"phase-{expected[1]}-{expected[0]}.json")
                        if info:
                            if (info["phase"], info["cycle"]) != expected:
                                raise ValueError("Wrong phase signal")
                            phase, cycle = expected
                            expected = next(transitions, None)
                    if now >= next_sample or (phase, cycle) != previous:
                        row = dict(s=round(now - start, 3), phase=phase, cycle=cycle, **mem.sample(pid))
                        # The frontend writes its report immediately before window.close.
                        # Never treat a partially torn-down renderer as idle memory.
                        if phase == "released" and (out / "performance-window.json").is_file():
                            return
                        samples.append(row)
                        log.write(json.dumps(row) + "\n")
                        log.flush()
                        next_sample = now + period
                    if previous == (phase, cycle):
                        continue
                    previous = phase, cycle
                    if phase == "minimize":
                        observe_minimize(_desktop, pid, out)
                        continue
                    if phase not in ("compose", "burst"):
                        continue
                    # Independent agent simulator. Only overwrite its own synthetic fixture.
                    file = out / "agent.tex"
                    for i in range(1, 2 if phase == "compose" else cfg["writes"] + 1):
                        target = f"agent {0 if phase == 'compose' else cycle}/{i}\n"
                        temp = out / "agent.next"
                        with temp.open("x", encoding="utf-8", newline="") as f:
                            f.write(target)
                        # Windows readers can transiently deny a rename. Check the
                        # fixture on every retry, so a changed file fails closed.
                        deadline = time.monotonic() + 1
                        while True:
                            try:
                                if file.read_text(encoding="utf-8") != revision:
                                    raise RuntimeError("Unexpected edit to agent fixture")
                                os.replace(temp, file)
                                break
                            except PermissionError:
                                if time.monotonic() >= deadline:
                                    raise
                                time.sleep(.025)
                        revision = target
                        if phase == "burst":
                            time.sleep(.018)
        finally:
            mem.kernel.CloseHandle(process)

    app = root / "app"
    return launch_in_hidden_desktop(app / "TeXline-v2.exe", out / "seed.tex", out, root / "profile", app,
                                    timeout_s=limit, probe=observe)


def memory_report(samples):
    summary = {key: percentiles([r[key] for r in samples if r["privateMiB"]])
               for key in ("privateMiB", "workingSetMiB", "webviewMiB", "compilerMiB")}
    # Preserve compatibility with earlier memory.jsonl captures. Process
    # working sets include shared mappings and are not a unique RAM count.
    metrics = ("privateMiB", "workingSetMiB", "webviewMiB", "webviewWorkingSetMiB",
               "compilerMiB", "compilerWorkingSetMiB", "compilerProcesses")
    summary["phases"] = {}
    for phase in dict.fromkeys(r["phase"] for r in samples):
        complete = [r for r in samples if r["phase"] == phase and not r["missing"] and r["privateMiB"]]
        summary["phases"][phase] = {k: percentiles([r[k] for r in complete if k in r]) for k in metrics}
    for phase in ("baseline", "released"):
        summary[phase] = percentiles([r["privateMiB"] for r in samples
                                      if r["phase"] == phase and r["privateMiB"]])
    rest = {}
    rest_working = {}
    for row in samples:
        if row["phase"] == "rest" and row["privateMiB"]:
            rest[row["cycle"]] = row["privateMiB"]
            rest_working[row["cycle"]] = row["workingSetMiB"]
    # Do not present a 2.5 second smoke run as the 60 second plateau.
    idle = [r for r in samples if r["phase"] in ("settling", "released")]
    if idle and "s" in idle[0]:
        summary["idlePrivateMiB"] = {}
        for seconds in (2, 15, 60):
            if idle[-1]["s"] - idle[0]["s"] < seconds:
                continue
            values = [r["privateMiB"] for r in idle if not r["missing"] and r["privateMiB"]
                      and seconds - 1 <= r["s"] - idle[0]["s"] <= seconds]
            if values:
                summary["idlePrivateMiB"][str(seconds)] = percentiles(values)
    summary["endOfCyclePrivateMiB"] = rest
    summary["endOfCycleWorkingSetMiB"] = rest_working
    summary["missedProcessReads"] = sum(r["missing"] for r in samples)
    summary["incompleteSamples"] = sum(bool(r["missing"]) for r in samples)
    return summary


def compare(report, base, tolerance):
    if not isinstance(base, dict) or not base.get("passed") or report["schema"] != base.get("schema") \
            or report["config"] != base.get("config") or report.get("viewport") != base.get("viewport"):
        return ["Baseline is missing, failed or used different workload or viewport"]
    errors = []
    for key, current in report["latencyMs"].items():
        prev = base["latencyMs"].get(key)
        if not prev:
            errors.append(f"{key} missing from baseline")
        elif min(current["count"], prev["count"]) >= 20:
            if current["p95"] > max(prev["p95"] + 1, prev["p95"] * (1 + tolerance / 100)):
                errors.append(f"{key} p95 {prev['p95']} -> {current['p95']} ms")
    for key in ("privateMiB", "workingSetMiB"):
        old, new = base["memory"][key]["max"], report["memory"][key]["max"]
        if new > max(old + 32, old * (1 + tolerance / 100)):
            errors.append(f"{key} peak {old} -> {new}")
    return errors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    parser.add_argument("--out-dir", type=Path, help="Fresh path for the private test copy")
    parser.add_argument("--empty-after", action="store_true", help="Close the sentinel before sampling idle memory")
    parser.add_argument("--quick", action="store_true", help="Reduced workload for a smoke check")
    parser.add_argument("--diagnostics", action="store_true",
                        help="Separate run with extra index, timeline, scheduled work and hidden window checks")
    parser.add_argument("--cycles", type=int, help="Project open/close pairs")
    parser.add_argument("--hours", type=float, default=0, help="Sustain edit cycles for at least this long")
    parser.add_argument("--rest", type=float, default=.5, help="Idle seconds after each cycle")
    parser.add_argument("--settle", type=float, help="Seconds to wait for memory recovery after closing tabs")
    parser.add_argument("--baseline", type=Path, help="Previous performance.json from identical conditions")
    parser.add_argument("--tolerance", type=float, default=25, help="Regression gate in percent")
    args = parser.parse_args()
    if os.name != "nt" or c.sizeof(c.c_void_p) != 8:
        parser.error("Use Windows x64 Python")
    if (args.cycles is not None and not 1 <= args.cycles <= 1000) or not 0 <= args.hours <= 24 or not 0 <= args.tolerance <= 1000:
        parser.error("Expected 1..1000 cycles, 0..24 hours, 0..1000 tolerance")
    settle = args.settle if args.settle is not None else (65 if args.hours else 2.5 if args.quick else 15)
    if not .5 <= args.rest <= 600:
        parser.error("Expected 0.5..600 seconds to rest")
    if not 2.5 <= settle <= 600:
        parser.error("Expected 2.5..600 seconds to settle")
    if not any(b"PERFORMANCE_MODE.json" in p.read_bytes() for p in (args.release / "dist").rglob("*.js")):
        parser.error("Build this revision of the WebView frontend in release/dist first")
    cfg = (dict(lines=6000, chapters=6, pages=12, edits=10, jumps=4, writes=8) if args.quick
           else dict(lines=100000, chapters=100, pages=500, edits=50, jumps=10, writes=32))
    cfg.update(cycles=args.cycles or (2 if args.quick else 3), durationMs=round(args.hours * 3600000),
               restMs=round(args.rest * 1000), settleMs=round(settle * 1000))
    if args.empty_after:
        cfg["emptyAfter"] = True
    if args.diagnostics:
        if not any(b"scheduledWork" in p.read_bytes() for p in (args.release / "dist").rglob("*.js")):
            parser.error("Diagnostics require a matching verification frontend")
        cfg["diagnostics"] = True
    if args.out_dir:
        root = args.out_dir.resolve()
        if root.is_relative_to((args.release / "dist").resolve()):
            parser.error("Output must be outside the release dist directory")
        root.mkdir(parents=True, exist_ok=False)
    else:
        root = Path(tempfile.mkdtemp(prefix="texline-performance-"))
    print(root, flush=True)
    app, out = root / "app", root / "out"
    for path in (app, out, root / "profile"):
        path.mkdir()
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(args.release / name, app / name)
    shutil.copytree(args.release / "dist", app / "dist")
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    fixtures(out, cfg)
    before = digests(out)
    samples = []
    try:
        rc = drive(root, cfg, samples)
        report = read_json(out / "performance-window.json")
        if not report:
            raise RuntimeError(f"No WebView report, exit code {rc}")
    except Exception as exc:
        rc = -1
        report = {"errors": [repr(exc)]}
    report.update(config=cfg, schema=1, memory=memory_report(samples), exitCode=rc,
                  frontendIndexSha256=hashlib.sha256((app / "dist" / "index.html").read_bytes()).hexdigest(),
                  hostSha256=hashlib.sha256((app / "TeXline-v2.exe").read_bytes()).hexdigest())
    errors = report["errors"]
    if rc or report.get("completed") != cfg["cycles"]:
        errors.append("Incomplete workload")
    if before != digests(out):
        errors.append("Immutable input changed")
    if (out / "agent.tex").read_text(encoding="utf-8") != f"agent {cfg['cycles']}/{cfg['writes']}\n":
        errors.append("Agent fixture mismatch")
    if not report["memory"]["privateMiB"]["count"] or not report["memory"]["released"]["count"]:
        errors.append("Missing process samples")
    if args.diagnostics:
        restored = read_json(out / "restored.json")
        if not restored.get("restored") or not report.get("details", {}).get("scheduledWork"):
            errors.append("Incomplete private-window or resource diagnostics")
        report["windowRestore"] = restored
    if args.baseline and not errors:
        try:
            errors.extend(compare(report, read_json(args.baseline), args.tolerance))
        except (AttributeError, KeyError, TypeError, ValueError, OSError) as exc:
            errors.append(f"Invalid baseline {exc}")
    report["passed"] = not errors
    summary = json.dumps(report, ensure_ascii=False, indent=2)
    (root / "performance.json").write_text(summary + "\n", encoding="utf-8")
    print(summary)
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
