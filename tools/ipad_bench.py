"""Hidden Win32 integration test. Instrument only a new disposable release copy."""
import json
import ctypes
from ctypes import wintypes
from pathlib import Path
import shutil
import socket
import subprocess
import time
import sys

from stress_bench import launch_in_hidden_desktop

tools = Path(__file__).resolve().parent
out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=False)
build = out / 'app'
build.mkdir()
for name in ('TeXline-v2.exe', 'WebView2Loader.dll'):
    shutil.copy2(tools.parent / 'release' / name, build / name)
shutil.copytree(tools.parent / 'release/dist', build / 'dist')
marker = tools.parent / 'release' / '.texline-installed'
if marker.is_file():
    shutil.copy2(marker, build / marker.name)
project = out / '中文 + sample'
project.mkdir()
fixture = project / 'cycle.tex'
fixture.write_text(r"""\documentclass{article}
\begin{document}
Hello from Windows
\end{document}
""", encoding='utf8')
# Only the verification WebView publishes credentials. Keep the secret out
# of process arguments, environment variables, logs and the release copy.
pair_uri = project / 'pair_uri.txt'
peers = []
assets = build / 'dist/assets'
suite, = assets.glob('verifySuite-*.js')
shutil.copyfile(tools / 'ipad_verify.mjs', suite)
index = build / 'dist/index.html'
index.write_text(index.read_text(encoding='utf8').replace('<head>', '<head><script type="module" src="./assets/' + suite.name + '"></script>'), encoding='utf8')
locked = project / 'locked.tex'
locked.write_bytes(b'locked')
kernel = ctypes.WinDLL('kernel32', use_last_error=True)
kernel.CreateFileW.restype = wintypes.HANDLE
handle = kernel.CreateFileW(str(locked), 0x80000000, 1, None, 3, 128, None)
assert handle != wintypes.HANDLE(-1).value
def probe(desktop, pid):
    user = ctypes.windll.user32
    windows = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def collect(hwnd, _):
        owner, name = wintypes.DWORD(), ctypes.create_unicode_buffer(128)
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        user.GetClassNameW(hwnd, name, len(name))
        if owner.value == pid and name.value == 'TeXlineV2Window':
            windows.append(bool(user.IsIconic(hwnd)))
        return True

    for _ in range(800):
        if pair_uri.is_file():
            try:
                uri = pair_uri.read_text(encoding='utf8')
                if uri.endswith('&tls=0'):
                    pair_uri.unlink()
                    peer = subprocess.Popen(['node', str(tools / 'ipad_peer.mjs'), str(fixture)],
                                            stdin=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
                    peers.append(peer)
                    peer.stdin.write(uri.encode('ascii'))
                    peer.stdin.close()
            except PermissionError:
                pass  # WebView may still be flushing the file
        if (project / 'result.json').exists():
            return
        if (project / 'inverse').exists():
            windows.clear()
            user.EnumDesktopWindows(desktop, collect, 0)
            if sorted(windows) == [False, True]:
                (project / 'only').write_text('yes')
                return
        time.sleep(0.1)


try:
    rc = launch_in_hidden_desktop(build / 'TeXline-v2.exe', fixture, project, out / 'profile', build, 85, probe=probe)
finally:
    kernel.CloseHandle(wintypes.HANDLE(handle))
    pair_uri.unlink(missing_ok=True)
    for peer in peers:
        try:
            peer.wait(timeout=5)
        except subprocess.TimeoutExpired:
            peer.kill()
            peer.wait()
assert len(peers) == 2 and all(peer.returncode == 0 for peer in peers)
report = json.loads((project / 'result.json').read_text(encoding='utf8'))
print(rc, report, sorted(p.name for p in project.iterdir()))
assert (project / 'lockProtected').exists() and locked.read_bytes() == b'locked'
assert not (out / 'profile/ipad-pair.bin').exists()
assert rc == 0 and report['ok'] and (project / 'inverse').exists()
for port in report['ports']:
    with socket.socket() as sock:
        sock.settimeout(1)
        assert sock.connect_ex(('127.0.0.1', port)) != 0
print('PASS stopped listeners and editor shutdown')
