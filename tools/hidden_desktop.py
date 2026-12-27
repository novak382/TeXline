"""Launch a verification copy on a private desktop, with graceful exit only."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import time
import uuid


class Startup(c.Structure):
    _fields_ = [("size", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR),
                ("title", w.LPWSTR), ("dimensions", w.DWORD * 8), ("show", w.WORD),
                ("reservedSize", w.WORD), ("reserved2", c.c_void_p), ("handles", w.HANDLE * 3)]


class Process(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


def launch_in_hidden_desktop(exe: Path, initial_tex: Path, out_dir: Path, udata_dir: Path,
                             cwd: Path, timeout_s: float = 180, *, probe=None,
                             desktop_id: uuid.UUID | None = None) -> int:
    """Run an optional probe(desktop, pid), then wait for normal exit.

    Use only with an isolated copy and a dedicated user profile. An exception
    or timeout requests WM_CLOSE on this process's own hidden windows only.
    """
    user = c.WinDLL("user32", use_last_error=True)
    kernel = c.WinDLL("kernel32", use_last_error=True)
    user.CreateDesktopW.restype = w.HANDLE
    # A restarting test may reuse its own desktop name while WebView2 is
    # still releasing the profile from the previous host process.
    name = "TeXlineVerify" + (desktop_id or uuid.uuid4()).hex
    desktop = user.CreateDesktopW(name, None, None, 0, 0x000F01FF, None)
    if not desktop:
        raise c.WinError(c.get_last_error())
    si = Startup(size=c.sizeof(Startup), desktop=name)
    pi = Process()

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def close(hwnd, unused):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(owner))
        if owner.value == pi.pid:
            user.PostMessageW(w.HWND(hwnd), 0x10, 0, 0)
        return True

    try:
        cmd = c.create_unicode_buffer(f'"{exe}" "{initial_tex}" --verify-dir "{out_dir}" '
                                      f'--user-data-dir "{udata_dir}"')
        if not kernel.CreateProcessW(str(exe), cmd, None, None, False, 0, None,
                                     str(cwd), c.byref(si), c.byref(pi)):
            raise c.WinError(c.get_last_error())
        deadline = time.monotonic() + timeout_s
        if probe:
            probe(desktop, pi.pid)
        while True:
            result = kernel.WaitForSingleObject(w.HANDLE(pi.process), 250)
            if result == 0:
                break
            if result != 258:
                raise c.WinError(c.get_last_error())
            if time.monotonic() >= deadline:
                raise TimeoutError(f"PID {pi.pid} did not finish, requesting normal close")
        status = w.DWORD()
        if not kernel.GetExitCodeProcess(w.HANDLE(pi.process), c.byref(status)):
            raise c.WinError(c.get_last_error())
        return status.value
    except BaseException:
        if pi.pid:
            user.EnumDesktopWindows(w.HANDLE(desktop), close, 0)
        raise
    finally:
        for handle in (pi.thread, pi.process):
            if handle:
                kernel.CloseHandle(w.HANDLE(handle))
        user.CloseDesktop(w.HANDLE(desktop))
