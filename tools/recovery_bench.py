"""Exercise draft recovery and window relocation in an isolated Windows copy."""
import ctypes
import json
import sys
import time
import uuid
from ctypes import wintypes as win
from pathlib import Path

from hidden_desktop import launch_in_hidden_desktop


def test_recovery(exe: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=False)
    fixture = out / 'fixture.tex'
    (out / 'empty.tex').write_text('delete this\n', encoding='utf-8', newline='')

    def probe(desktop, pid):
        user = ctypes.windll.user32
        windows = []

        @ctypes.WINFUNCTYPE(win.BOOL, win.HWND, win.LPARAM)
        def collect(hwnd, _):
            owner = win.DWORD()
            name = ctypes.create_unicode_buffer(128)
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            user.GetClassNameW(hwnd, name, len(name))
            if owner.value == pid and name.value == 'TeXlineV2Window':
                windows.append(hwnd)
            return True

        for _ in range(450):
            if (out / 'recover.json').exists():
                return
            if (out / 'display-ready.json').exists():
                windows.clear()
                user.EnumDesktopWindows(desktop, collect, 0)
                if len(windows) == 2:
                    break
            time.sleep(0.1)
        results = {'twoWindows': len(windows) == 2}
        for i, hwnd in enumerate(windows):
            # No global broadcast. Only move the two top-level windows of our test child.
            user.ShowWindow(hwnd, 9)  # SW_RESTORE
            user.SetWindowPos(hwnd, 0, -29000, -29000, 840, 630, 0x14)
            results[f'offscreen{i}'] = not user.MonitorFromWindow(hwnd, 0)
            user.PostMessageW(hwnd, 0x007E, 32, 0)  # WM_DISPLAYCHANGE
            for _ in range(60):
                if user.MonitorFromWindow(hwnd, 0):
                    break
                time.sleep(0.03)
            rect = win.RECT()
            user.GetWindowRect(hwnd, ctypes.byref(rect))
            rect.bottom = rect.top + 20
            results[f'captionVisible{i}'] = bool(user.MonitorFromRect(ctypes.byref(rect), 0))
        (out / 'display-done.json').write_text(json.dumps(results), encoding='utf-8')

    # Both launches use one private WebView2 profile. Keep the desktop identity
    # stable during the handoff, as in the continuity-stage restart check.
    desktop_id = uuid.uuid4()
    for prepare in (True, False):
        (out / 'P0_MODE.json').write_text(json.dumps({'prepare': prepare}), encoding='utf-8')
        fixture.write_text('original\n' if prepare else 'external\n', encoding='utf-8', newline='')
        rc = launch_in_hidden_desktop(exe, fixture, out, out / 'private-user-data', exe.parent,
                                      probe=None if prepare else probe, desktop_id=desktop_id)
        if rc:
            raise RuntimeError(f'Test instance exited with {rc}')
        for stem in (['prepare'] if prepare else ['recover', 'display-done']):
            results = json.loads((out / f'{stem}.json').read_text(encoding='utf-8'))
            print(stem, results, flush=True)
            if not results or any(value is not True for value in results.values()):
                raise RuntimeError(f'{stem} failed')


if __name__ == '__main__':
    test_recovery(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve())
