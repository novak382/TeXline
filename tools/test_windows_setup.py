"""Test the shipped installer on a private Windows desktop in a fresh directory."""
import argparse
import ctypes as ct
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
from time import monotonic, sleep
import uuid
import winreg

import package_windows as package


class Startup(ct.Structure):
    _fields_ = [
        ("size", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR),
        ("title", w.LPWSTR), ("dimensions", w.DWORD * 8),
        ("show", w.WORD), ("reserved2size", w.WORD), ("reserved2", ct.c_void_p),
        ("handles", w.HANDLE * 3),
    ]


class Process(ct.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE),
                ("pid", w.DWORD), ("tid", w.DWORD)]


def run(exe: Path, arguments: str, *, uninstall=False) -> int:
    user = ct.WinDLL("user32", use_last_error=True)
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    user.CreateDesktopW.restype = w.HANDLE
    name = "TeXlineSetupTest" + uuid.uuid4().hex
    desk = user.CreateDesktopW(name, None, None, 0, 0x000F01FF, None)
    if not desk:
        raise ct.WinError(ct.get_last_error())
    si, pi = Startup(), Process()
    si.size = ct.sizeof(si)
    si.desktop = name
    try:
        cmd = ct.create_unicode_buffer(f'"{exe}" /S {arguments}')
        if not kernel.CreateProcessW(str(exe), cmd, None, None, False, 0, None,
                                     str(exe.parent), ct.byref(si), ct.byref(pi)):
            raise ct.WinError(ct.get_last_error())
        if kernel.WaitForSingleObject(w.HANDLE(pi.process), 120000) != 0:
            raise TimeoutError(exe.name)
        status = w.DWORD()
        if not kernel.GetExitCodeProcess(w.HANDLE(pi.process), ct.byref(status)):
            raise ct.WinError(ct.get_last_error())
        if uninstall:
            # NSIS launches a temporary copy which must keep the desktop alive.
            until = monotonic() + 30
            while exe.exists() and monotonic() < until:
                sleep(.15)
        return status.value
    finally:
        for handle in (pi.thread, pi.process):
            if handle:
                kernel.CloseHandle(w.HANDLE(handle))
        user.CloseDesktop(w.HANDLE(desk))


def integration():
    shortcut = Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs/TeXline.lnk"
    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\TeXline"
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as k:
            registration = winreg.QueryInfoKey(k)
    except FileNotFoundError:
        registration = None
    return registration, shortcut.read_bytes() if shortcut.exists() else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("scratch", type=Path)
    args = parser.parse_args()
    setup, scratch = args.exe.resolve(strict=True), args.scratch.resolve()
    scratch.mkdir(parents=True, exist_ok=False)
    dest = scratch / "安装 + TeXline"
    before = integration()
    files = package.collect_files()
    assert run(setup, f"/D={dest}") == 0
    for name, data in files.items():
        assert (dest / name).read_bytes() == data, name
    assert integration() == before
    assert (dest / "Uninstall.exe").is_file()
    assert not (dest / "runtime").exists()
    assert not (dest / "apple" / "companion").exists()
    print("PASS install", len(files), "exact files, native companion", flush=True)
    notes = dest / "paper.tex"
    notes.write_bytes(b"private fixture")
    prefs = dest / ".webview2-data" / "fixture"
    prefs.parent.mkdir()
    prefs.write_bytes(b"local data")
    # Simulate a legacy installation with inert placeholder files.
    for relative in ("runtime/node.exe", "runtime/LICENSE", "apple/companion/server.mjs", "apple/companion/windows.mjs"):
        item = dest / relative
        item.parent.mkdir(parents=True, exist_ok=True)
        item.write_bytes(b"obsolete")
    (dest / "LICENSE").write_bytes(b"repair this")
    assert run(setup, f"/D={dest}") == 0
    assert (dest / "LICENSE").read_bytes() == files["LICENSE"]
    assert not (dest / "runtime").exists()
    assert not (dest / "apple" / "companion").exists()
    assert notes.read_bytes() == b"private fixture" and prefs.read_bytes() == b"local data"
    print("PASS repair and user-file preservation", flush=True)
    assert run(dest / "Uninstall.exe", "", uninstall=True) == 0
    until = monotonic() + 35
    while ((dest / "Uninstall.exe").exists() or (dest / "TeXline.exe").exists()) and monotonic() < until:
        sleep(.15)
    assert not (dest / "Uninstall.exe").exists()
    assert not any((dest / name).exists() for name in files)
    assert notes.read_bytes() == b"private fixture" and prefs.read_bytes() == b"local data"
    assert integration() == before
    assert run(setup, f"/D={dest}") != 0, "must not overwrite a non-app directory"
    assert notes.read_bytes() == b"private fixture" and not (dest / "TeXline.exe").exists()
    print("PASS uninstall, untouched shell, foreign folder refused")


if __name__ == "__main__":
    main()
