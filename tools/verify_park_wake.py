"""Measure a parked Win32 host externally and verify three real WebView restarts.

Use a separate executable copy, transient WebView profile and hidden desktop.
The only changed asset in that copy is the private verification entry.
"""
import argparse
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import time

from hidden_desktop import launch_in_hidden_desktop
from verify_performance import Memory, read_json


def wake(desktop, pid):
    user = c.WinDLL("user32", use_last_error=True)
    matches = []

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def collect(hwnd, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(owner))
        if owner.value == pid and user.IsWindowVisible(w.HWND(hwnd)):
            title = c.create_unicode_buffer(256)
            user.GetWindowTextW(w.HWND(hwnd), title, len(title))
            if title.value == "TeXline":
                matches.append(hwnd)
        return True

    if not user.EnumDesktopWindows(w.HANDLE(desktop), collect, 0) or len(matches) != 1:
        raise RuntimeError("Missing unique parked window")
    # A window message on this process's private desktop only. No global input.
    hwnd = w.HWND(matches[0])
    if not user.PostMessageW(hwnd, 0x100, 0x0D, 1):
        raise c.WinError(c.get_last_error())
    return matches[0]


def prepare(app, release):
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copyfile(release / name, app / name)
    shutil.copytree(release / "dist", app / "dist")
    chunk, = (app / "dist/assets").glob("verifySuite-*.js")
    js = chunk.read_text("utf8")
    hit = re.search(r'async function (\w+)\((\w+),(\w+)\)\{if\(\w+.currentFilePath===\w+\(\w+,"engine-trial.tex"', js)
    api = re.search(r'(\w+)\.invoke\("debug.writeText"', js)
    if not hit or not api or f'{hit[1]} as runVerificationSuite' not in js:
        raise RuntimeError("Verification entry changed")
    index = hit.start() + hit[0].index('{') + 1
    body = Path(__file__).with_suffix(".js").read_text("utf8")
    probe = "return await (async(app,dir,api)=>{" + body + "})(" + ",".join([hit[2], hit[3], api[1]]) + ");"
    chunk.write_text(js[:index] + probe + js[index:], "utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    root = args.out.resolve()
    if root.is_relative_to(args.release.resolve()):
        parser.error("Use a fresh directory outside the release")
    root.mkdir(parents=True, exist_ok=False)
    app, work, profile = (root / s for s in ("app", "work", "profile"))
    for folder in (app, work, profile):
        folder.mkdir()
    prepare(app, args.release)
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    file = work / "中文 test.tex"
    data = "% park fixture\n\\documentclass{article}\n\\begin{document}\n保留原文 $a+b$\n\\end{document}\n".encode()
    file.write_bytes(data)
    mem = Memory()
    results = []

    def observe(desktop, pid):
        cycle, closed, last, first_web = 0, None, None, None
        started = launch = time.monotonic()
        # Reopen once as soon as the native title appears, once after
        # browser shutdown and once after a full minute. A closed
        # controller and an exited browser process are distinct events.
        bounds = (1, 15, 62)
        with (root / "tree.jsonl").open("x", encoding="utf8") as stream:
            while time.monotonic() - launch < 170:
                now = time.monotonic()
                if (work / "failure.json").is_file():
                    raise RuntimeError((work / "failure.json").read_text("utf-8-sig"))
                row = mem.sample(pid)
                stream.write(json.dumps(dict(t=now - launch, cycle=cycle, **row)) + "\n")
                stream.flush()
                if first_web is None and row["webviewMiB"]:
                    first_web = round((now - started) * 1000)
                if cycle == 3:
                    if read_json(work / "finished.json").get("restored"):
                        if first_web is None:
                            raise RuntimeError("Last WebView was not observed")
                        return
                elif read_json(work / f"closed-{cycle}.json").get("cycle") == cycle:
                    if closed is None:
                        if first_web is None:
                            raise RuntimeError("Missing active WebView")
                        closed, tail, observed = now, [], []
                    observed.append((round(now - closed, 3), row["privateMiB"], row["sampledProcesses"]))
                    if cycle and now - closed >= 12:
                        if (row["missing"] or row["sampledProcesses"] != 1 or not row["privateMiB"]
                                or row["webviewMiB"] or row["compilerProcesses"]):
                            raise RuntimeError("Expected only the parked host")
                        tail.append(row)
                    if now - closed >= bounds[cycle]:
                        if file.read_bytes() != data or (cycle and len(tail) < 5):
                            raise RuntimeError("Source changed or samples missing")
                        hwnd = wake(desktop, pid)
                        if last is not None and hwnd != last:
                            raise RuntimeError("Native host changed")
                        last = hwnd
                        info = dict(cycle=cycle, samples=len(tail), firstWebProcessMs=first_web,
                                    processesAtWake=row["sampledProcesses"], privateAtWake=row["privateMiB"])
                        if tail:
                            info["atThreeSeconds"] = next(x for x in observed if x[0] >= 3)
                            info["observedSingleHostSeconds"] = next(x[0] for x in observed if x[2] == 1)
                            info.update({key: statistics.median(v[key] for v in tail)
                                         for key in ("privateMiB", "workingSetMiB")})
                        results.append(info)
                        cycle += 1
                        closed = first_web = None
                        started = time.monotonic()
                time.sleep(.15 if closed is not None else .04)
        raise TimeoutError("Park or restart not observed")

    rc = launch_in_hidden_desktop(app / "TeXline-v2.exe", file, work, profile, app,
                                  timeout_s=190, probe=observe)
    if rc or len(results) != 3 or file.read_bytes() != data or not (work / "reopened.png").is_file():
        raise RuntimeError("Incomplete park and wake verification")
    report = json.dumps(results, indent=2)
    (root / "result.json").write_text(report + "\n", "utf8")
    print(report)


if __name__ == "__main__":
    main()
