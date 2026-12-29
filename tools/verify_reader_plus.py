"""Isolated Reader UI and export tests. Supply a lab fixture, a fresh output directory and a first-page term.
python -B tools/verify_reader_plus.py release fixture.pdf lab/newRun Needlepoint --lang zh --record
For scans use --only region,print,copy. Print is intercepted before the system dialog.
"""
import argparse
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import uuid
import zipfile

from hidden_desktop import Startup, Process
from verify_web_reader import resize_test_window
from verify_performance import Memory

CASES = ('browse', 'ink', 'region', 'reorder', 'split', 'extract', 'merge', 'copy', 'print')


def check(ok, reason):
    if not ok:
        raise AssertionError(reason)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def launch(app, pdf, output, args):
    """Same isolation as hidden_desktop, adding explicit language and a memory series."""
    user, kernel = (c.WinDLL(name, use_last_error=True) for name in ('user32', 'kernel32'))
    user.CreateDesktopW.restype = w.HANDLE
    name = 'TeXlineVerify' + uuid.uuid4().hex
    si, pi = Startup(size=c.sizeof(Startup), desktop=name), Process()
    exe = app / 'TeXline.exe'
    command = subprocess.list2cmdline([str(exe), str(pdf), '--'+args.lang, '--verify-dir', str(output),
                                       '--user-data-dir', str(output/'profile')])
    desktop = user.CreateDesktopW(name, None, None, 0, 0x000F01FF, None)
    if not desktop:
        raise c.WinError(c.get_last_error())
    samples, clock, first = [], time.perf_counter, None

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def close(hwnd, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(owner))
        if owner.value == pi.pid:
            user.PostMessageW(w.HWND(hwnd), 0x10, 0, 0)
        return True

    try:
        memory = Memory()
        start = clock()
        if not kernel.CreateProcessW(str(exe), c.create_unicode_buffer(command), None, None, False, 0,
                                     None, str(app), c.byref(si), c.byref(pi)):
            raise c.WinError(c.get_last_error())
        if args.width:
            resize_test_window(desktop, pi.pid, args.width)
        while True:
            wait = kernel.WaitForSingleObject(w.HANDLE(pi.process), 80 if first is None else 350)
            if wait == 0:
                break
            if wait != 258:
                raise c.WinError(c.get_last_error())
            elapsed = round(clock()-start, 3)
            if first is None and (output/'00.png').exists():
                first = elapsed
            if not samples or elapsed >= samples[-1]['seconds'] + .3:
                samples.append(dict(seconds=elapsed, **memory.sample(pi.pid)))
            if elapsed > args.timeout:
                raise TimeoutError(f'PID {pi.pid} timed out, requesting normal close')
        status = w.DWORD()
        if not kernel.GetExitCodeProcess(w.HANDLE(pi.process), c.byref(status)):
            raise c.WinError(c.get_last_error())
        check(status.value == 0, f'host exited {status.value}')
    except BaseException:
        if pi.pid:
            user.EnumDesktopWindows(w.HANDLE(desktop), close, 0)
        raise
    finally:
        for h in (pi.thread, pi.process):
            if h:
                kernel.CloseHandle(w.HANDLE(h))
        user.CloseDesktop(w.HANDLE(desktop))
        (output/'memory.json').write_text(json.dumps(dict(firstCaptureSeenSeconds=first, samples=samples), indent=2))


class PdfProbe:
    """Inspect text fingerprints, rotation and standard annotations through PDFium."""
    def __init__(self, dll):
        self.dll = c.CDLL(str(dll))
        p, i = c.c_void_p, c.c_int
        def bind(name, result, *params):
            fn = getattr(self.dll, name)
            fn.argtypes, fn.restype = params, result
            return fn
        self.open = bind('FPDF_LoadMemDocument64', p, p, c.c_size_t, c.c_char_p)
        self.close = bind('FPDF_CloseDocument', None, p)
        self.count = bind('FPDF_GetPageCount', i, p)
        self.page = bind('FPDF_LoadPage', p, p, i)
        self.end = bind('FPDF_ClosePage', None, p)
        self.rotation = bind('FPDFPage_GetRotation', i, p)
        self.turn = bind('FPDFPage_SetRotation', None, p, i)
        self.text = bind('FPDFText_LoadPage', p, p)
        self.chars = bind('FPDFText_CountChars', i, p)
        self.unicode = bind('FPDFText_GetUnicode', c.c_uint, p, i)
        self.end_text = bind('FPDFText_ClosePage', None, p)
        self.annotations = bind('FPDFPage_GetAnnotCount', i, p)
        self.annot = bind('FPDFPage_GetAnnot', p, p, i)
        self.subtype = bind('FPDFAnnot_GetSubtype', i, p)
        self.contents = bind('FPDFAnnot_GetStringValue', c.c_ulong, p, c.c_char_p, p, c.c_ulong)
        self.end_annot = bind('FPDFPage_CloseAnnot', None, p)
        self.destroy = bind('FPDF_DestroyLibrary', None)
        bind('FPDF_InitLibrary', None)()

    def read(self, data, check_ink=False, angles=None):
        doc = self.open(data, len(data), None)
        check(doc, 'PDFium cannot load PDF')
        pages = []
        try:
            for index in range(self.count(doc)):
                page = self.page(doc, index)
                check(page, f'PDFium cannot load page {index+1}')
                try:
                    if angles and index in angles:
                        self.turn(page, angles[index])
                    text = self.text(page)
                    check(text, f'PDFium cannot load text {index+1}')
                    try:
                        chars = self.chars(text)
                        check(chars >= 0, 'bad text count')
                        sha = hashlib.sha256(b''.join(self.unicode(text, j).to_bytes(4, 'little')
                                                       for j in range(chars))).hexdigest()
                    finally:
                        self.end_text(text)
                    kinds = []
                    saved_notes = set()
                    for k in range(self.annotations(page)):
                        item = self.annot(page, k)
                        check(item, 'unreadable annotation')
                        try:
                            kind = self.subtype(item)
                            kinds.append(kind)
                            if check_ink and index == 0 and kind in (1, 3):
                                buffer = c.create_string_buffer(16384)
                                size = self.contents(item, b'Contents', buffer, len(buffer))
                                if 2 <= size <= len(buffer):
                                    saved_notes.add((kind, buffer.raw[:size-2].decode('utf-16le')))
                        finally:
                            self.end_annot(item)
                    if check_ink and index == 0:
                        check({(1, 'Rechecked · 已核对'), (3, '公式 · Fig. 2')} <= saved_notes,
                              'edited Text or FreeText annotation contents differ')
                    pages.append((sha, self.rotation(page), sorted(kinds)))
                finally:
                    self.end(page)
        finally:
            self.close(doc)
        check(pages, 'empty PDF')
        return pages


def exported(folder, pattern):
    matches = list(folder.glob(pattern))
    check(len(matches) == 1, f'expected one {pattern}, got {len(matches)}')
    return matches[0]


def verify_files(folder, probe, original, before, report):
    case = folder.name
    check((folder/'guard.json').read_bytes() == b'protected', 'overwrote existing file')
    check(not list(folder.glob('*.tmp')) and not (folder/'abort.json').exists(), 'leftover export')
    check(report['pages'] == len(original), 'wrong UI page count')
    if case in ('browse', 'print'):
        return
    if case == 'region':
        from PIL import Image
        path = exported(folder, '[!0-9]*.png')
        with Image.open(path) as png:
            png.load()
            check(png.width > 30 and png.height > 30 and png.format == 'PNG', 'bad region PNG')
            check(list(png.size) == report['crop'], 'PNG resolution differs from UI')
            check(any(a != b for a, b in png.convert('RGB').getextrema()), 'solid region PNG')
    elif case == 'split':
        path = exported(folder, '*.zip')
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            check(len(set(names)) == len(names) == 2 and all(n.lower().endswith('.pdf') for n in names), 'bad split names')
            check(archive.testzip() is None, 'ZIP CRC mismatch')
            for part, pages in zip(names, (original[:1], original[1:])):
                check(probe.read(archive.read(part)) == pages, 'split page fingerprints or annotations differ')
    else:
        path = exported(folder, '*.pdf')
        if case == 'copy':
            check(digest(path) == before, 'copy differs bytewise')
        actual = probe.read(path.read_bytes(), check_ink=case == 'ink')
        expected = original.copy()
        if case == 'reorder':
            # PDFium changes text order and synthetic breaks with /Rotate.
            # Require equality in BOTH orientations, using only in-memory
            # PDFium rotation on a fresh independent document on each side.
            source = folder.parent/'app'/'Spectral notes.pdf'
            check(digest(source) == before, 'fixture changed')
            angle = original[0][1]
            rotated = probe.read(source.read_bytes(), angles={0:(angle+1)%4})[0]
            restored = probe.read(path.read_bytes(), angles={1:angle})[1]
            check(restored == original[0], 'restored orientation text or annotations differ')
            expected[:2] = [original[1], rotated]
        elif case == 'merge':
            check(len(actual) == len(original)+1, 'merge count')
            actual = actual[:-1]
        elif case == 'extract':
            expected = original[1:2]
        elif case == 'ink':
            text, angle, markers = original[0]
            expected[0] = text, angle, sorted(markers+[1, 3, 9, 10, 12, 15])
        check(len(actual) == len(expected), f'wrong page count {len(actual)} vs {len(expected)}')
        for i, (page, ref) in enumerate(zip(actual, expected)):
            check(page == ref, f'page {i+1} mismatch {page} vs {ref}')
    return {'sha256': digest(path), 'bytes': path.stat().st_size}


def run(args):
    stage, sample, output = args.release.resolve(), args.sample.resolve(strict=True), args.output.resolve()
    cases = args.only.split(',')
    check(cases and set(cases) <= set(CASES) and len(set(cases)) == len(cases), 'invalid cases')
    check(sample.is_file() and sample.suffix.lower() == '.pdf', 'expected a lab PDF')
    check(not output.is_relative_to(stage / 'dist'), 'output inside dist')
    check(not output.is_relative_to(Path('D:/TeXworks-Research').resolve()), 'choose a separate lab')
    output.mkdir(parents=True, exist_ok=False)
    app = output/'app'
    view = app/'dist'
    shutil.copytree(stage/'dist', view)
    exe = stage/'TeXline.exe'
    if not exe.exists():
        exe = stage/'TeXline-v2.exe'
    shutil.copyfile(exe, app/'TeXline.exe')
    shutil.copyfile(stage/'WebView2Loader.dll', app/'WebView2Loader.dll')
    pdf = app/'Spectral notes.pdf'
    before = digest(sample)
    shutil.copyfile(sample, pdf)
    html = view/'reader.html'
    body = html.read_text('utf8')
    check('</body>' in body, 'missing reader HTML')
    html.write_text(body.replace('</body>', '<script type="module" src="./verify.js"></script></body>'), 'utf8')
    fixture = Path(__file__).with_suffix('.js').read_text('utf8')
    dll = args.pdfium.resolve(strict=True)
    probe = PdfProbe(dll)
    summary = dict(app=digest(exe), source=before, pdfium=digest(dll), language=args.lang,
                   width=args.width, passed={}, failed={})
    os.environ['TEXLINE_READER_TEST_OUTPUT'] = '1'
    try:
        original = probe.read(pdf.read_bytes())
        summary['pages'] = len(original)
        for case in cases:
            folder = output/case
            folder.mkdir()
            (folder/'guard.json').write_bytes(b'protected')
            cfg = dict(test=case, term=args.term, record=args.record, lang=args.lang, prune=args.allow_prune)
            (view/'verify.js').write_text('const config='+json.dumps(cfg)+';\n'+fixture, 'utf8')
            print('RUN', case, flush=True)
            try:
                launch(app, pdf, folder, args)
                report = json.loads((folder/'ui.json').read_text('utf8'))
                check(report.get('ok') and not (folder/'99.png').exists(), report.get('error', 'UI failed'))
                check((folder/'00.png').exists() and (folder/'09.png').exists(), 'missing UI captures')
                result = verify_files(folder, probe, original, before, report)
                summary['passed'][case] = result
                print('PASS', case, flush=True)
            except Exception as err:
                summary['failed'][case] = str(err)
                print('FAIL', case, str(err), flush=True)
                if isinstance(err, TimeoutError):
                    raise
            finally:
                check(digest(sample) == digest(pdf) == before, 'source PDF changed')
                (output/'summary.json').write_text(json.dumps(summary, indent=2))
    finally:
        probe.destroy()
    check(not summary['failed'], 'failed cases: '+', '.join(summary['failed']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', type=Path)
    parser.add_argument('sample', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('term')
    parser.add_argument('--only', default=','.join(CASES))
    parser.add_argument('--lang', choices=['zh', 'en'], default='zh')
    parser.add_argument('--record', action='store_true')
    parser.add_argument('--allow-prune', action='store_true', help='Confirm link pruning on disposable exports only')
    parser.add_argument('--width', type=int, default=0)
    parser.add_argument('--timeout', type=float, default=65)
    parser.add_argument('--pdfium', type=Path, required=True)
    run(parser.parse_args())
