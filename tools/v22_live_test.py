"""Exercise TeX's actual redirected stdin protocol, including a killed waiting worker."""
import ctypes
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time


@contextmanager
def worker_job():
    if os.name != "nt":
        yield (lambda _: None, lambda proc: proc.kill())
        return
    from ctypes import wintypes as w
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.CreateJobObjectW.restype = w.HANDLE
    job = w.HANDLE(api.CreateJobObjectW(None, None))
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())

    class Accounting(ctypes.Structure):
        _fields_ = [("time", ctypes.c_longlong * 4), ("faults", w.DWORD), ("total", w.DWORD),
                    ("active", w.DWORD), ("terminated", w.DWORD)]

    def assign(proc):
        if not api.AssignProcessToJobObject(job, w.HANDLE(int(proc._handle))):
            proc.kill()
            raise ctypes.WinError(ctypes.get_last_error())

    def stop(_proc):
        if not api.TerminateJobObject(job, 1):
            raise ctypes.WinError(ctypes.get_last_error())

    try:
        yield assign, stop
        info = Accounting()
        for _ in range(50):
            if not api.QueryInformationJobObject(job, 1, ctypes.byref(info), ctypes.sizeof(info), None):
                raise ctypes.WinError(ctypes.get_last_error())
            if not info.active:
                break
            time.sleep(.01)
        assert info.total and not info.active, f"Job still contains {info.active} processes"
        print(f"job total={info.total} active={info.active}")
    finally:
        api.TerminateJobObject(job, 1)
        api.CloseHandle(job)


def live(engine, slides=False, cancel=False):
    with tempfile.TemporaryDirectory(prefix=engine, dir=Path.cwd() / ".tmp-v22") as tmp:
        root = Path(tmp)
        env = dict(os.environ, openout_any="p")
        for var in ("TMP", "TEMP", "TMPDIR", "TEXMFVAR", "TEXMFCONFIG", "TEXMFCACHE", "VARTEXFONTS"):
            env[var] = "." if var == "TEXMFCACHE" else tmp
        options = dict(cwd=tmp, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        def run(*args):
            result = subprocess.run(args, capture_output=True, timeout=60, **options)
            if result.returncode:
                raise RuntimeError(str(result.stdout[-1300:] + result.stderr[-500:]))
            return result.stdout

        preamble = (r"\documentclass{beamer}\usepackage{tikz}" if slides
                    else r"\documentclass{article}\usepackage{amsmath,amsthm}")
        cjk = engine in ("xelatex", "lualatex") and shutil.which("kpsewhich") and subprocess.run(
            ["kpsewhich", "ctexart.cls"], stdout=subprocess.DEVNULL, **options).returncode == 0
        if cjk:
            preamble = r"\documentclass[fontset=fandol]{ctexart}\usepackage{fontspec,amsmath,amsthm}"
        original = (preamble + "\n\\begin{document}\nOriginal\n\\end{document}\n").encode()
        source = root / "original.tex"
        source.write_bytes(original)
        before = source.stat().st_mtime_ns
        key = secrets.token_hex(16)
        sample = r"TeX $x^2+\sum_{i=1}^n i$"
        if cjk:
            sample += " 中文"
        warm = "\\begin{frame}\n" + sample + "\n\\end{frame}" if slides else "\\thispagestyle{empty}\n" + sample
        driver = (preamble + "\n\\begin{document}\n" + warm + "\n\\clearpage\n"
                  "\\typeout{TEXLINE-READY-" + key + "}\\read-1 to\\TexlineGo\n"
                  "\\input{piece.tex}\n\\typeout{TEXLINE-ACK-" + key + "}\n\\end{document}\n")
        (root / "driver.tex").write_bytes(driver.encode())
        flags = ["-no-shell-escape", "-halt-on-error", "-synctex=0"]
        fmt = engine == "pdflatex" and not cancel
        if fmt:
            run(engine, "-ini", *flags, "-interaction=nonstopmode", "-jobname=warm", "&pdflatex",
                "mylatexformat.ltx", "driver.tex")
            assert (root / "warm.fmt").stat().st_size > 0
        start = time.perf_counter()
        cmd = [engine, *flags, "-interaction=scrollmode", *(["-fmt=./warm"] if fmt else []), "driver.tex"]
        with worker_job() as (assign, stop), subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              **options) as proc:
            assign(proc)
            timer = threading.Timer(240 if engine == 'lualatex' else 60, proc.kill)
            timer.start()
            log = bytearray()
            ready = ack = None
            try:
                while chunk := proc.stdout.read1(4096):
                    log.extend(chunk)
                    del log[:-16384]
                    if not ready and ("TEXLINE-READY-" + key).encode() in log:
                        if cancel:
                            stop(proc)
                            proc.wait(5)
                            assert source.read_bytes() == original and source.stat().st_mtime_ns == before
                            assert proc.poll() is not None
                            print(engine, "cancelled at READY, exited")
                            return
                        piece = ("\\begin{frame}[fragile]\nSecond $y^2$\n\\end{frame}" if slides else
                                 "\\pagestyle{empty}\\thispagestyle{empty}\n"
                                 "\\ifcsname c@equation\\endcsname\\setcounter{equation}{7}\\fi\nSecond\\begin{equation}y^2\\end{equation}")
                        if cjk:
                            piece += "\n第二页"
                        (root / "piece.tmp").write_bytes((piece + "\n\\par\\clearpage\n").encode())
                        (root / "piece.tmp").replace(root / "piece.tex")
                        timer.cancel()
                        timer = threading.Timer(15, proc.kill)
                        timer.start()
                        ready = time.perf_counter()
                        proc.stdin.write(b"go\n")
                        proc.stdin.flush()
                        proc.stdin.close()
                    if not ack and ("TEXLINE-ACK-" + key).encode() in log:
                        ack = time.perf_counter()
                status = proc.wait(5)
                end = time.perf_counter()
                assert ready and ack and ready <= ack <= end and status == 0, repr(log[-1500:])
            finally:
                timer.cancel()
                if proc.poll() is None:
                    proc.kill()
                proc.wait(5)
        pdf = (root / "driver.pdf").read_bytes()
        assert pdf.startswith(b"%PDF-") and pdf.rstrip().endswith(b"%%EOF")
        assert re.search(rb"(?m)^Pages:\s+2\s*$", run("pdfinfo", "driver.pdf"))
        text = run("pdftotext", "-f", "2", "-l", "2", "driver.pdf", "-")
        assert b"Second" in text and (slides or b"(8)" in text), text
        assert source.read_bytes() == original and source.stat().st_mtime_ns == before
        print(engine, "beamer" if slides else "ctexart" if cjk else "article", f"fmt={fmt} workerReadyMs={(ready-start)*1000:.1f}",
              f"executionMs={(end-ready)*1000:.1f} finalTailMs={(end-ack)*1000:.1f}",
              "pages=2 sourceUnchanged=true exited=true")


if __name__ == "__main__":
    live("pdflatex")
    live("pdflatex", slides=True)
    live("pdflatex", cancel=True)
    if shutil.which("lualatex"):
        live("lualatex")
    if shutil.which("xelatex"):
        live("xelatex")
