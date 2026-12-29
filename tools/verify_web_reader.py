"""Exercise an isolated copy only. Use a synthetic PDF containing the requested search term."""
from pathlib import Path
import sys, json, shutil, hashlib, time
import ctypes as c
from ctypes import wintypes as w
from hidden_desktop import launch_in_hidden_desktop
from verify_performance import Memory

def resize_test_window(desktop, pid, width):
    user = c.WinDLL('user32',use_last_error=True)
    found = []
    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def resize(hwnd, _):
        owner, name = w.DWORD(), c.create_unicode_buffer(80)
        user.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(owner))
        if owner.value == pid and user.GetClassNameW(w.HWND(hwnd),name,len(name)) and name.value == 'TeXlineReader':
            found.append(user.SetWindowPos(w.HWND(hwnd), None, 10, 10, width, 900, 0x14))
        return True
    for _ in range(100):
        user.EnumDesktopWindows(w.HANDLE(desktop),resize,0)
        if found: break
        time.sleep(.04)
    assert found and found[0], 'hidden reader not resized'

def run(stage, sample, output, term, width=0):
    output.mkdir(parents=True, exist_ok=False)
    app = output / 'app'
    shutil.copytree(stage / 'dist', app / 'dist')
    binary = stage / 'TeXline.exe'
    if not binary.exists(): binary = stage / 'TeXline-v2.exe'
    shutil.copyfile(binary, app / 'TeXline.exe')
    shutil.copyfile(stage / 'WebView2Loader.dll', app / 'WebView2Loader.dll')
    pdf = app / 'Spectral notes.pdf'
    shutil.copyfile(sample, pdf)
    digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    before = digest(pdf)
    view = app / 'dist'
    html = view / 'reader.html'
    html.write_text(html.read_text('utf8').replace('</body>', '<script type="module" src="./verify.js"></script></body>'), 'utf8')
    fixture = Path(__file__).with_name('verify_web_reader.js').read_text('utf8')
    memory = Memory()
    for i in range(2):
        record = 'globalThis.recordReader=true;\n' if '--record' in sys.argv else ''
        (view / 'verify.js').write_text(record+'const term='+json.dumps(term)+',reopen='+str(i)+';\n'+fixture,'utf8')
        path = output / str(i)
        path.mkdir()
        t0 = time.monotonic()
        def probe(desktop, pid):
            if width: resize_test_window(desktop,pid,width)
            for _ in range(120):
                if (path/'00.png').exists() or (path/'99.png').exists(): break
                time.sleep(.1)
            stats = dict(firstCaptureSeconds=round(time.monotonic()-t0,3), **memory.sample(pid))
            print(i, stats,flush=True)
            (path/'memory.json').write_text(json.dumps(stats))
        status = launch_in_hidden_desktop(app/'TeXline.exe',pdf,path,output/'profile',app,timeout_s=24,probe=probe)
        assert before == digest(pdf), 'PDF was modified'
        assert not status and (path/'08.png').exists() and not (path/'99.png').exists(), (status,path)
        time.sleep(.6)
    print('Reader round trip passed',before)

if __name__ == '__main__':
    run(*(Path(p).resolve() for p in sys.argv[1:4]),sys.argv[4],int(sys.argv[5]) if len(sys.argv)>5 else 0)
