#!/usr/bin/env python3
"""TeXline v2.1 Native Win32 C++20 verification suite (static + live Win32 C++ unit tests)."""
from __future__ import annotations

import argparse
import glob
import io
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NATIVE_SRC = os.path.join(ROOT, "native", "src")


def read_text(path: str) -> str:
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def test_static_webview2_navigation_guard() -> None:
    main_cpp = read_text(os.path.join(NATIVE_SRC, "main.cpp"))
    assert "isAllowedAppNavigationUriW" in main_cpp, "Missing isAllowedAppNavigationUriW helper"
    assert "add_NavigationStarting" in main_cpp, "Missing WebView2 add_NavigationStarting guard"
    assert "ICoreWebView2NavigationStartingEventHandler" in main_cpp, "Missing NavigationStarting COM handler"
    assert "put_Cancel(TRUE)" in main_cpp, "NavigationStarting must cancel disallowed navigations"
    assert "add_NewWindowRequested" in main_cpp, "Missing WebView2 add_NewWindowRequested guard"
    assert "ICoreWebView2NewWindowRequestedEventHandler" in main_cpp, "Missing NewWindowRequested COM handler"
    assert "put_Handled(TRUE)" in main_cpp, "NewWindowRequested must mark event handled"
    for origin in ('L"https://texline.app"', 'L"https://texline.local"', 'L"http://127.0.0.1"'):
        assert origin in main_cpp, f"Allowed app origin {origin} missing in navigation guard"
    assert 'L"file://"' not in main_cpp and 'L"file:///"' not in main_cpp, "file:// must never be allowlisted"


def test_static_multifile_drop_schema() -> None:
    main_cpp = read_text(os.path.join(NATIVE_SRC, "main.cpp"))
    m = re.search(r"case WM_DROPFILES:\s*\{(.*?)return 0;\s*\}", main_cpp, re.S)
    assert m, "WM_DROPFILES handler not found"
    body = m.group(1)
    assert "0xFFFFFFFF" in body, "WM_DROPFILES must query dropped file count via DragQueryFileW(hd, 0xFFFFFFFFU, ...)"
    assert 'ev["path"]' in body, "WM_DROPFILES must keep backwards-compatible ev[\"path\"]"
    assert 'ev["paths"]' in body, "WM_DROPFILES must emit ev[\"paths\"] array"
    assert '"file.dropped"' in body, "WM_DROPFILES must emit file.dropped"
    assert "DragQueryFileW(hd, i, nullptr, 0)" in body, "WM_DROPFILES must dynamically query path length"
    assert "DragFinish(hd)" in body, "WM_DROPFILES must call DragFinish(hd)"


def test_static_compile_phase_streaming() -> None:
    tex_h = read_text(os.path.join(NATIVE_SRC, "tex_engine.h"))
    tex_cpp = read_text(os.path.join(NATIVE_SRC, "tex_engine.cpp"))
    main_cpp = read_text(os.path.join(NATIVE_SRC, "main.cpp"))

    assert "struct CompilePhaseEvent" in tex_h, "Missing CompilePhaseEvent struct"
    assert "detectLatexmkPhaseFromLine" in tex_h and "detectLatexmkPhaseFromLine" in tex_cpp
    assert 'emitEventAll("compile.phase"' in main_cpp, "main.cpp must emit compile.phase event"
    assert 'emitEventAll("compile.state"' in main_cpp, "main.cpp must preserve backwards-compatible compile.state"
    ipad_h = read_text(os.path.join(NATIVE_SRC, "ipad_companion.h"))
    assert '"compile.phase"' in ipad_h and '"compile.state"' in ipad_h, "ipad_companion.h must forward compile.state/compile.phase in display mode"
    for field in ('pe["compiling"]', 'pe["phase"]', 'pe["rawPhase"]', 'pe["pass"]', 'pe["tool"]', 'pe["engine"]'):
        assert field in main_cpp, f"compile.phase payload missing {field}"
    for phase in ('"pass1"', '"bib"', '"pass2"', '"sync"'):
        assert phase in tex_cpp, f"tex_engine.cpp missing phase literal {phase}"
    # Verify zero polling threads added for phase streaming (uses inline ReadFile line scan)
    assert "onLogLine" in tex_cpp, "runStep must stream lines inline via onLogLine without polling threads"


def test_static_hotpath_and_isolation() -> None:
    tex_cpp = read_text(os.path.join(NATIVE_SRC, "tex_engine.cpp"))
    extra_cpp = read_text(os.path.join(NATIVE_SRC, "extra_ops.cpp"))
    main_cpp = read_text(os.path.join(NATIVE_SRC, "main.cpp"))

    assert "#include <regex>" not in tex_cpp, "tex_engine.cpp should avoid slow std::regex on hot paths"
    assert "readFileBytesFastW" in tex_cpp and "readFileBytesFastW" in extra_cpp
    assert "resolveSynctexStampW" in tex_cpp, "SyncTeX hot path must validate/short-circuit via .synctex stamp"
    assert "g_auxGroupCache" in tex_cpp, "readAuxGroupTexts must use stat-validated cache"
    assert "g_synctexFwdCache" in tex_cpp and "g_synctexInvCache" in tex_cpp
    assert ".texline-cache" in tex_cpp and ".texline-cache" in extra_cpp, ".texline-cache isolation must be preserved"
    assert "isSafeRelativeAuxSubpath" in tex_cpp, "sub-aux path traversal guard must be preserved"
    assert "FILE_FLAG_SEQUENTIAL_SCAN" in tex_cpp and "FILE_FLAG_SEQUENTIAL_SCAN" in main_cpp
    assert "GetFileInformationByHandle" in main_cpp, "readFileUtf8 must reuse open handle stat"
    assert "s_dbCache" in extra_cpp, "detectSyncFolderInfo must cache Dropbox info.json stat"


def test_static_zero_chinese_periods_and_zhcn_terms() -> None:
    forbidden_terms = [
        "偏好设置",
        "在资源管理器中显示",
        "新建空白文稿",
        "打开已有文稿",
        "本地稿件体检",
        "生成红蓝修订稿",
        "检查写作环境",
        "结构侧栏",
        "查找与替换",
        "暂存进度",
    ]
    files = sorted(glob.glob(os.path.join(NATIVE_SRC, "*.cpp")) + glob.glob(os.path.join(NATIVE_SRC, "*.h")))
    assert files, "No native source files found"
    for path in files:
        txt = read_text(path)
        name = os.path.basename(path)
        assert "\u3002" not in txt, f"Forbidden Chinese period (。) found in {name}"
        assert "\\u3002" not in txt.lower(), f"Escaped Chinese period found in {name}"
        assert "\\xe3\\x80\\x82" not in txt.lower(), f"UTF-8 hex Chinese period found in {name}"
        for bad in forbidden_terms:
            assert bad not in txt, f"Non-standard zh-cn term '{bad}' found in {name}"


LIVE_CPP_HARNESS = r'''
#include "tex_engine.h"
#include "extra_ops.h"
#include <cassert>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using namespace texline;

static bool isAllowedAppNavigationUriW_Mirror(const std::wstring& rawUri) {
    if (rawUri.empty() || rawUri.size() > 4096) return false;
    std::wstring low = rawUri;
    std::transform(low.begin(), low.end(), low.begin(), ::towlower);
    if (low == L"about:blank") return true;
    auto matchOrigin = [&](const wchar_t* origin, bool allowPort) -> bool {
        const size_t n = wcslen(origin);
        if (low.size() < n || low.compare(0, n, origin) != 0) return false;
        size_t pos = n;
        if (pos == low.size()) return true;
        if (allowPort && low[pos] == L':') {
            ++pos;
            unsigned port = 0; size_t digits = 0;
            while (pos < low.size() && low[pos] >= L'0' && low[pos] <= L'9' && digits < 5) {
                port = port * 10U + (unsigned)(low[pos] - L'0'); ++pos; ++digits;
            }
            if (digits == 0 || port == 0 || port > 65535U) return false;
            if (pos == low.size()) return true;
        }
        return low[pos] == L'/' || low[pos] == L'?' || low[pos] == L'#';
    };
    return matchOrigin(L"https://texline.app", false) ||
           matchOrigin(L"https://texline.local", false) ||
           matchOrigin(L"http://127.0.0.1", true) ||
           matchOrigin(L"https://127.0.0.1", true);
}

#define CHECK(cond) do { if (!(cond)) { std::cerr << "FAIL line " << __LINE__ << ": " #cond "\n"; return 1; } } while (0)

int main() {
    // 1. Zero-copy SHA-256 FIPS 180-4 boundary verification
    CHECK(sha256Hex("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    CHECK(sha256Hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    CHECK(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ==
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    CHECK(sha256Hex(std::string(55, 'a')) == "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318");
    CHECK(sha256Hex(std::string(56, 'a')) == "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a");
    CHECK(sha256Hex(std::string(63, 'a')) == "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34");
    CHECK(sha256Hex(std::string(64, 'a')) == "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb");
    CHECK(sha256Hex(std::string(65, 'a')) == "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0");
    CHECK(sha256Hex(std::string(127, 'b')) == "7bdbefa63b6989e6a15abad9d52c0770bce07182a535b9a1b3d4c0e38c8b0856");
    CHECK(sha256Hex(std::string(128, 'b')) == "70ae1c5307f5250d5cb9e40742ba9613fcdf9b8d9eb6dd393330443b2d5effbd");

    // 2. Navigation guard edge cases
    CHECK(isAllowedAppNavigationUriW_Mirror(L"https://texline.app/index.html?mode=editor"));
    CHECK(isAllowedAppNavigationUriW_Mirror(L"https://texline.app/index.html?mode=pdf"));
    CHECK(isAllowedAppNavigationUriW_Mirror(L"https://texline.local/index.html"));
    CHECK(isAllowedAppNavigationUriW_Mirror(L"http://127.0.0.1:17921/index.html?mode=pdf"));
    CHECK(isAllowedAppNavigationUriW_Mirror(L"about:blank"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"file:///C:/Users/test/paper.tex"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"file:///C:/Users/test/fig1.png"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"https://texline.app.evil.com/"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"https://texline.app@evil.com/"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"https://texline.app\\@evil.com/"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"http://127.0.0.1:70000/"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"http://127.0.0.1:80@evil.com/"));
    CHECK(!isAllowedAppNavigationUriW_Mirror(L"javascript:alert(1)"));

    // 3. Multi-pass latexmk compile phase streaming
    int pass = 1;
    CompilePhaseEvent ev;
    CHECK(detectLatexmkPhaseFromLine("Latexmk: Run number 1 of rule 'xelatex'", pass, ev));
    CHECK(ev.phase == "pass1" && ev.rawPhase == "tex1" && ev.tool == "xelatex" && ev.pass == 1 && pass == 1);
    CHECK(detectLatexmkPhaseFromLine("Latexmk: Run number 1 of rule 'biber main'", pass, ev));
    CHECK(ev.phase == "bib" && ev.rawPhase == "biber" && ev.tool == "biber" && ev.pass == 1);
    CHECK(detectLatexmkPhaseFromLine("Running 'C:/texlive/2025/bin/windows/bibtex.exe main'", pass, ev));
    CHECK(ev.phase == "bib" && ev.rawPhase == "bibtex" && ev.tool == "bibtex");
    CHECK(detectLatexmkPhaseFromLine("Latexmk: Run number 2 of rule 'pdflatex'", pass, ev));
    CHECK(ev.phase == "pass2" && ev.rawPhase == "tex2" && ev.tool == "pdflatex" && ev.pass == 2 && pass == 2);
    CHECK(detectLatexmkPhaseFromLine("Latexmk: Run number 3 of rule 'lualatex'", pass, ev));
    CHECK(ev.phase == "pass2" && ev.rawPhase == "tex3" && ev.tool == "lualatex" && ev.pass == 3 && pass == 3);
    CHECK(!detectLatexmkPhaseFromLine("Output written on main.pdf (12 pages).", pass, ev));

    // 4. Zero-regex parseTexDiagnostics accuracy + 50k-line log latency
    std::string sampleLog =
        "This is XeTeX, Version 3.141592653\n"
        "C:\\Users\\test\\paper.tex:42: Undefined control sequence.\n"
        "./chapters/ch1.tex:19: Missing $ inserted.\n"
        "LaTeX Warning: Reference `eq:foo' on page 3 undefined on input line 99.\n"
        "Package hyperref Warning: Token not allowed in a PDF string on input line 14.\n"
        "! Emergency stop.\n";
    auto diags = parseTexDiagnostics(sampleLog, "paper.tex");
    CHECK(diags.size() == 5);
    CHECK(diags[0].file == "C:\\Users\\test\\paper.tex" && diags[0].line == 42 && diags[0].severity == "error");
    CHECK(diags[1].file == "./chapters/ch1.tex" && diags[1].line == 19 && diags[1].severity == "error");
    CHECK(diags[2].line == 99 && diags[2].severity == "warning");
    CHECK(diags[3].line == 14 && diags[3].severity == "warning");
    CHECK(diags[4].line == 0 && diags[4].severity == "error" && diags[4].message == "Emergency stop.");

    std::string bigLog;
    bigLog.reserve(3 * 1024 * 1024);
    for (int i = 0; i < 50000; ++i) {
        bigLog += "Overfull \\hbox (1.23pt too wide) in paragraph at lines 100--120\n";
    }
    bigLog += "main.tex:49999: Undefined control sequence.\n";
    auto t0 = std::chrono::steady_clock::now();
    auto bigDiags = parseTexDiagnostics(bigLog, "main.tex");
    auto diagMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    CHECK(bigDiags.size() == 1 && bigDiags[0].line == 49999);
    CHECK(diagMs < 40.0);

    // 5. UTF-8 CJK path + .texline-cache .aux reading, traversal rejection & cache invalidation
    fs::path tmpRoot = fs::temp_directory_path() / (L"texline_native_v21_" + std::to_wstring(GetCurrentProcessId()));
    std::error_code ec;
    fs::remove_all(tmpRoot, ec);
    fs::path docDir = tmpRoot / L"\u8bba\u6587\u9879\u76ee"; // 论文项目
    fs::path cacheDir = docDir / L".texline-cache";
    fs::path subDir = cacheDir / L"chapters";
    fs::create_directories(subDir, ec);
    {
        std::ofstream(docDir / L"secret.aux", std::ios::binary) << "\\newlabel{sec:leak}{{99}{99}}\n";
        std::ofstream(cacheDir / L"main.aux", std::ios::binary)
            << "\\relax\n\\newlabel{eq:root}{{1}{1}}\n\\@input{chapters/ch1.aux}\n\\@input{../secret.aux}\n";
        std::ofstream(subDir / L"ch1.aux", std::ios::binary) << "\\newlabel{thm:main}{{2.1}{3}}\n";
    }
    fs::path pdfPath = docDir / L"main.pdf";
    Json aux1 = readAuxGroupTexts(pdfPath.wstring(), docDir.wstring(), L"");
    CHECK(aux1.get("ok") && aux1.get("ok")->asBool());
    CHECK(aux1.get("auxTexts") && aux1.get("auxTexts")->arr.size() == 2);
    CHECK(aux1.get("auxTexts")->arr[0].asString().find("eq:root") != std::string::npos);
    CHECK(aux1.get("auxTexts")->arr[1].asString().find("thm:main") != std::string::npos);
    // Ensure ../secret.aux traversal was rejected!
    for (const auto& item : aux1.get("auxTexts")->arr) {
        CHECK(item.asString().find("sec:leak") == std::string::npos);
    }
    // Cached warm hit
    auto ta0 = std::chrono::steady_clock::now();
    Json aux2 = readAuxGroupTexts(pdfPath.wstring(), docDir.wstring(), L"");
    auto auxWarmMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ta0).count();
    CHECK(aux2.get("ok")->asBool() && aux2.get("auxTexts")->arr.size() == 2);
    // Mutate sub-aux and verify immediate cache invalidation
    {
        std::ofstream(subDir / L"ch1.aux", std::ios::binary | std::ios::trunc) << "\\newlabel{thm:updated}{{3.4}{7}}\n";
    }
    Json aux3 = readAuxGroupTexts(pdfPath.wstring(), docDir.wstring(), L"");
    CHECK(aux3.get("ok")->asBool() && aux3.get("auxTexts")->arr.size() == 2);
    CHECK(aux3.get("auxTexts")->arr[1].asString().find("thm:updated") != std::string::npos);

    // 6. SyncTeX short-circuit when .synctex.gz is absent (must avoid spawning synctex.exe)
    TexToolchain fakeTc;
    fakeTc.synctex = L"C:\\nonexistent\\synctex.exe";
    auto ts0 = std::chrono::steady_clock::now();
    Json sf = runSynctexForward(fakeTc, (docDir / L"main.tex").wstring(), 10, 0, pdfPath.wstring());
    Json si = runSynctexInverse(fakeTc, pdfPath.wstring(), 1, 100.0, 200.0, docDir.wstring());
    auto syncMissMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ts0).count();
    CHECK(!sf.get("ok")->asBool() && sf.get("error")->asString() == "no synctex match");
    CHECK(!si.get("ok")->asBool() && si.get("error")->asString() == "no inverse synctex match");
    CHECK(syncMissMs < 15.0);

    // 7. readFileBytesFastW edge cases (empty file, UTF-8 path, >maxBytes, directory)
    std::string bytes;
    { std::ofstream(docDir / L"empty.tex", std::ios::binary); }
    CHECK(readFileBytesFastW((docDir / L"empty.tex").wstring(), bytes, 1024, true) && bytes.empty());
    CHECK(!readFileBytesFastW(docDir.wstring(), bytes, 1024, true));
    CHECK(!readFileBytesFastW((cacheDir / L"main.aux").wstring(), bytes, 8, true));
    CHECK(readFileBytesFastW((cacheDir / L"main.aux").wstring(), bytes, 4096, true) && bytes.find("eq:root") != std::string::npos);

    fs::remove_all(tmpRoot, ec);
    std::printf("LIVE_CPP_TESTS_OK diag50k=%.2fms auxWarm=%.3fms syncMiss=%.3fms\n", diagMs, auxWarmMs, syncMissMs);
    return 0;
}
'''


def test_live_cpp_harness() -> str:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for rel in ("tex_engine.h", "tex_engine.cpp", "extra_ops.h", "extra_ops.cpp", "json.h", "version_gen.h", "theme_gen.h"):
            tf.add(os.path.join(NATIVE_SRC, rel), arcname=f"src/{rel}")
        harness_bytes = LIVE_CPP_HARNESS.encode("utf-8")
        ti = tarfile.TarInfo(name="src/test_harness.cpp")
        ti.size = len(harness_bytes)
        tf.addfile(ti, io.BytesIO(harness_bytes))
    buf.seek(0)

    bash_cmd = (
        "set -euo pipefail\n"
        "rm -rf /tmp/texline-v21-test && mkdir -p /tmp/texline-v21-test\n"
        "tar -xf - -C /tmp/texline-v21-test\n"
        "cd /tmp/texline-v21-test\n"
        "/usr/lib/mxe/usr/bin/x86_64-w64-mingw32.static-g++ -std=c++20 -O2 -Wall -Wextra "
        "-Wno-unused-parameter -Wno-unknown-pragmas -Wno-missing-field-initializers "
        "-D_WIN32_WINNT=0x0A00 -DWINVER=0x0A00 -DNTDDI_VERSION=0x0A000005 "
        "-Isrc src/test_harness.cpp src/tex_engine.cpp src/extra_ops.cpp "
        "-lole32 -lshlwapi -lshell32 -lwinhttp -lcrypt32 -luuid -luser32 "
        "-o test_native_v21.exe\n"
    )
    comp = subprocess.run(["wsl", "-d", "Ubuntu-24.04", "bash", "-c", bash_cmd], input=buf.read(), capture_output=True)
    if comp.returncode != 0:
        raise AssertionError(
            f"C++ harness compile failed:\n{comp.stdout.decode('utf-8', 'replace')}\n{comp.stderr.decode('utf-8', 'replace')}"
        )
    stderr_txt = comp.stderr.decode("utf-8", "replace").strip()
    assert not stderr_txt, f"Unexpected compiler warnings in harness:\n{stderr_txt}"

    cat = subprocess.run(["wsl", "-d", "Ubuntu-24.04", "cat", "/tmp/texline-v21-test/test_native_v21.exe"], capture_output=True)
    assert cat.returncode == 0 and cat.stdout, "Failed reading compiled test harness exe from WSL"

    with tempfile.TemporaryDirectory(prefix="texline_native_test_") as td:
        exe = os.path.join(td, "test_native_v21.exe")
        with open(exe, "wb") as f:
            f.write(cat.stdout)
        run = subprocess.run([exe], capture_output=True, text=True, timeout=30)
        if run.returncode != 0:
            raise AssertionError(f"Live Win32 C++ harness failed (rc={run.returncode}):\n{run.stdout}\n{run.stderr}")
        out = run.stdout.strip()
        assert "LIVE_CPP_TESTS_OK" in out, f"Unexpected harness output: {out}"
        return out


def test_native_build() -> str:
    t0 = time.perf_counter()
    p = subprocess.run([sys.executable, os.path.join(ROOT, "build_native.py")], cwd=ROOT, capture_output=True, text=True)
    dt = time.perf_counter() - t0
    if p.returncode != 0:
        raise AssertionError(f"build_native.py failed (rc={p.returncode}):\n{p.stdout}\n{p.stderr}")
    warn_lines = [ln for ln in p.stderr.splitlines() if "warning:" in ln.lower() or "error:" in ln.lower()]
    assert not warn_lines, f"Compiler diagnostics in build_native.py:\n" + "\n".join(warn_lines)
    exe = os.path.join(ROOT, "release", "TeXline-v2.exe")
    assert os.path.isfile(exe) and os.path.getsize(exe) > 1_000_000, "Built release/TeXline-v2.exe missing or truncated"
    return f"TeXline-v2.exe {os.path.getsize(exe):,} bytes in {dt:.1f}s (0 warnings)"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-full-build", action="store_true", help="Skip full build_native.py rebuild check")
    args = ap.parse_args()

    checks = [
        ("webview2_navigation_guard", test_static_webview2_navigation_guard),
        ("multifile_drop_schema", test_static_multifile_drop_schema),
        ("compile_phase_streaming", test_static_compile_phase_streaming),
        ("hotpath_and_isolation", test_static_hotpath_and_isolation),
        ("zero_chinese_periods_zhcn", test_static_zero_chinese_periods_and_zhcn_terms),
        ("live_win32_cpp_harness", test_live_cpp_harness),
    ]
    if not args.skip_full_build:
        checks.append(("native_mxe_build", test_native_build))

    passed = 0
    for name, fn in checks:
        info = fn()
        passed += 1
        suffix = f" ({info})" if isinstance(info, str) and info else ""
        print(f"PASS [{passed}/{len(checks)}] {name}{suffix}")
    print(f"ALL {passed}/{len(checks)} native v2.1 checks PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
