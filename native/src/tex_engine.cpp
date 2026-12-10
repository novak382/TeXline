#include "tex_engine.h"
#include <shlwapi.h>
#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>

namespace fs = std::filesystem;

namespace texline {

static std::wstring findExeOnPath(const std::wstring& exeName, const std::vector<std::wstring>& extraDirs) {
    wchar_t buf[MAX_PATH * 4]{};
    DWORD n = SearchPathW(nullptr, exeName.c_str(), nullptr, (DWORD)std::size(buf), buf, nullptr);
    if (n > 0 && n < std::size(buf)) return std::wstring(buf, n);
    std::error_code ec;
    for (const auto& d : extraDirs) {
        fs::path p = fs::path(d) / exeName;
        if (fs::is_regular_file(p, ec)) return p.wstring();
    }
    return {};
}

TexToolchain discoverTexToolchain() {
    std::vector<std::wstring> dirs;
    for (int y = 2027; y >= 2019; --y) {
        dirs.push_back(L"C:\\texlive\\" + std::to_wstring(y) + L"\\bin\\windows");
        dirs.push_back(L"C:\\texlive\\" + std::to_wstring(y) + L"\\bin\\win32");
    }
    dirs.push_back(L"C:\\Program Files\\MiKTeX\\miktex\\bin\\x64");
    TexToolchain tc;
    tc.pdflatex = findExeOnPath(L"pdflatex.exe", dirs);
    tc.xelatex = findExeOnPath(L"xelatex.exe", dirs);
    tc.lualatex = findExeOnPath(L"lualatex.exe", dirs);
    tc.latexmk = findExeOnPath(L"latexmk.exe", dirs);
    tc.synctex = findExeOnPath(L"synctex.exe", dirs);
    const std::wstring& ref = !tc.xelatex.empty() ? tc.xelatex : tc.pdflatex;
    if (!ref.empty()) tc.binDir = fs::path(ref).parent_path().wstring();
    return tc;
}

static std::string readHeadUtf8(const std::wstring& path, size_t maxBytes = 16384) {
    std::ifstream ifs(fs::path(path), std::ios::binary);
    if (!ifs) return {};
    std::string buf(maxBytes, '\0');
    ifs.read(buf.data(), (std::streamsize)maxBytes);
    buf.resize((size_t)ifs.gcount());
    return buf;
}

static std::string trimStr(std::string s) {
    auto ns = [](unsigned char ch) { return !std::isspace(ch); };
    s.erase(s.begin(), std::find_if(s.begin(), s.end(), ns));
    s.erase(std::find_if(s.rbegin(), s.rend(), ns).base(), s.end());
    return s;
}

void detectRootAndEngine(const std::wstring& activeFile, const std::string& requestedEngine,
                         std::wstring& outRootFile, std::string& outEngine) {
    outRootFile = activeFile;
    std::string head = readHeadUtf8(activeFile, 8192), line, detectedProg;
    std::istringstream iss(head);
    for (int n = 0; n < 25 && std::getline(iss, line); ++n) {
        std::string t = trimStr(line);
        if (t.rfind("%", 0) != 0) continue;
        std::string low = t;
        std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return (char)std::tolower(c); });
        if (auto p = low.find("!tex root"); p != std::string::npos) {
            if (auto eq = t.find('=', p); eq != std::string::npos) {
                std::string rel = trimStr(t.substr(eq + 1));
                std::error_code ec;
                fs::path cand = fs::weakly_canonical(fs::path(activeFile).parent_path() / utf8ToWide(rel), ec);
                if (!rel.empty() && !ec && fs::is_regular_file(cand, ec)) outRootFile = cand.wstring();
            }
        }
        auto pp = low.find("!tex program");
        if (pp == std::string::npos) pp = low.find("!tex ts-program");
        if (pp != std::string::npos) {
            if (auto eq = t.find('=', pp); eq != std::string::npos) {
                std::string p = trimStr(low.substr(eq + 1));
                for (const char* eng : {"xelatex", "lualatex", "pdflatex", "latexmk"})
                    if (p.find(eng) != std::string::npos) { detectedProg = eng; break; }
            }
        }
    }
    if (!requestedEngine.empty() && requestedEngine != "auto") { outEngine = requestedEngine; return; }
    if (!detectedProg.empty()) { outEngine = detectedProg; return; }
    std::string rh = (outRootFile == activeFile) ? head : readHeadUtf8(outRootFile, 16384);
    bool cjk = rh.find("xeCJK") != std::string::npos || rh.find("{ctex") != std::string::npos ||
               rh.find("ctexart") != std::string::npos || rh.find("ctexrep") != std::string::npos ||
               rh.find("ctexbook") != std::string::npos || rh.find("{fontspec}") != std::string::npos;
    outEngine = cjk ? "xelatex" : "pdflatex";
}

static std::vector<Diagnostic> parseTexDiagnostics(const std::string& log, const std::string& defaultFile) {
    std::vector<Diagnostic> out;
    std::istringstream iss(log);
    std::string line;
    static const std::regex flErr(R"(^\s*((?:[A-Za-z]:)?[^:\r\n]+?\.(?:tex|sty|cls|bbl|aux)):(\d+):\s*(.+)$)");
    static const std::regex warnRe(R"(^(LaTeX|Package\s+\S+|Class\s+\S+)\s+Warning:\s*(.+)$)");
    static const std::regex warnLineRe(R"(on input line (\d+))");

    while (std::getline(iss, line) && out.size() < 120) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        std::smatch m;
        if (std::regex_match(line, m, flErr)) {
            out.push_back({m[1].str(), std::atoi(m[2].str().c_str()), "error", trimStr(m[3].str())});
        } else if (line.rfind("! ", 0) == 0) {
            std::string msg = trimStr(line.substr(2));
            if (out.empty() || out.back().message.find(msg) == std::string::npos) out.push_back({defaultFile, 0, "error", msg});
        } else if (std::regex_match(line, m, warnRe)) {
            std::smatch lm;
            int ln = std::regex_search(line, lm, warnLineRe) ? std::atoi(lm[1].str().c_str()) : 0;
            out.push_back({defaultFile, ln, "warning", trimStr(m[1].str() + " Warning: " + m[2].str())});
        }
    }
    return out;
}

static std::wstring quoteArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\"") == std::wstring::npos) return arg;
    std::wstring res = L"\"";
    for (wchar_t c : arg) { if (c == L'"') res += L"\\\""; else res.push_back(c); }
    return res + L"\"";
}

static bool runSimpleProcessCapture(const std::wstring& cmdLine, const std::wstring& workDir,
                                    std::string& outStdout, DWORD& outExitCode, DWORD timeoutMs = 8000) {
    HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
    if (!hJob) return false;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));

    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE hRead = nullptr, hWrite = nullptr;
    if (!CreatePipe(&hRead, &hWrite, &sa, 0)) { CloseHandle(hJob); return false; }
    SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);
    HANDLE hInNul = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    HANDLE inheritList[2] = {hWrite, hInNul != INVALID_HANDLE_VALUE ? hInNul : hWrite};
    DWORD inheritCnt = (hInNul != INVALID_HANDLE_VALUE) ? 2 : 1;

    STARTUPINFOEXW siex{}; siex.StartupInfo.cb = sizeof(siex);
    siex.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    siex.StartupInfo.wShowWindow = SW_HIDE;
    siex.StartupInfo.hStdOutput = hWrite; siex.StartupInfo.hStdError = hWrite;
    siex.StartupInfo.hStdInput = (hInNul != INVALID_HANDLE_VALUE) ? hInNul : nullptr;

    SIZE_T attrSize = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
    std::vector<char> attrBuf(attrSize);
    siex.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuf.data());
    bool attrOk = InitializeProcThreadAttributeList(siex.lpAttributeList, 1, 0, &attrSize) &&
                  UpdateProcThreadAttribute(siex.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritList, inheritCnt * sizeof(HANDLE), nullptr, nullptr);
    if (!attrOk) {
        CloseHandle(hWrite); CloseHandle(hRead); CloseHandle(hJob);
        if (hInNul != INVALID_HANDLE_VALUE) CloseHandle(hInNul);
        return false;
    }

    PROCESS_INFORMATION pi{};
    std::wstring cmd = cmdLine;
    BOOL ok = CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, TRUE,
                             CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr,
                             workDir.empty() ? nullptr : workDir.c_str(), &siex.StartupInfo, &pi);
    DeleteProcThreadAttributeList(siex.lpAttributeList);
    CloseHandle(hWrite);
    if (hInNul != INVALID_HANDLE_VALUE) CloseHandle(hInNul);
    if (!ok) { CloseHandle(hRead); CloseHandle(hJob); return false; }
    if (!AssignProcessToJobObject(hJob, pi.hProcess)) {
        TerminateProcess(pi.hProcess, 1); CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(hRead); CloseHandle(hJob);
        return false;
    }
    ResumeThread(pi.hThread);

    std::string buf;
    std::thread reader([&]() {
        char tmp[4096]; DWORD n = 0;
        while (ReadFile(hRead, tmp, sizeof(tmp), &n, nullptr) && n > 0) buf.append(tmp, n);
    });
    DWORD waitRes = WaitForSingleObject(pi.hProcess, timeoutMs);
    if (waitRes == WAIT_TIMEOUT) { TerminateJobObject(hJob, 1); WaitForSingleObject(pi.hProcess, 1500); }
    GetExitCodeProcess(pi.hProcess, &outExitCode);
    TerminateJobObject(hJob, 1);
    CloseHandle(hJob); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    if (reader.joinable()) reader.join();
    CloseHandle(hRead);
    outStdout = std::move(buf);
    return waitRes != WAIT_TIMEOUT;
}

static std::wstring ansiOrUtf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    for (UINT cp : {(UINT)CP_UTF8, (UINT)CP_ACP}) {
        DWORD fl = (cp == CP_UTF8) ? MB_ERR_INVALID_CHARS : 0;
        int len = MultiByteToWideChar(cp, fl, s.data(), (int)s.size(), nullptr, 0);
        if (len > 0) { std::wstring w(len, L'\0'); MultiByteToWideChar(cp, fl, s.data(), (int)s.size(), w.data(), len); return w; }
    }
    return {};
}

Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || texPath.empty() || pdfPath.empty()) { res["error"] = "synctex binary or paths unavailable"; return res; }
    std::wstring workDir = fs::path(pdfPath).parent_path().wstring();
    std::error_code ec;
    fs::path relTex = fs::relative(fs::path(texPath), fs::path(workDir), ec);
    std::wstring texArg = (!ec && !relTex.empty() && relTex.wstring().rfind(L"..", 0) != 0) ? relTex.wstring() : texPath;
    std::wstring spec = std::to_wstring(std::max(1, line)) + L":" + std::to_wstring(std::max(0, col)) + L":" + texArg;
    std::wstring cmd = quoteArg(tc.synctex) + L" view -i " + quoteArg(spec) + L" -o " + quoteArg(fs::path(pdfPath).filename().wstring());
    std::string out; DWORD code = 1;
    if (!runSimpleProcessCapture(cmd, workDir, out, code, 6000)) { res["error"] = "failed to spawn synctex"; return res; }
    std::istringstream iss(out); std::string l;
    bool inRes = false; int page = 0; double h = 0, v = 0, W = 0, H = 0, x = 0, y = 0;
    while (std::getline(iss, l)) {
        if (!l.empty() && l.back() == '\r') l.pop_back();
        if (l == "SyncTeX result begin") { inRes = true; continue; }
        if (l == "SyncTeX result end") break;
        if (!inRes) continue;
        if (l.rfind("Page:", 0) == 0 && !page) page = std::atoi(l.c_str() + 5);
        else if (l.rfind("x:", 0) == 0 && x == 0) x = std::atof(l.c_str() + 2);
        else if (l.rfind("y:", 0) == 0 && y == 0) y = std::atof(l.c_str() + 2);
        else if (l.rfind("h:", 0) == 0 && h == 0) h = std::atof(l.c_str() + 2);
        else if (l.rfind("v:", 0) == 0 && v == 0) v = std::atof(l.c_str() + 2);
        else if (l.rfind("W:", 0) == 0 && W == 0) W = std::atof(l.c_str() + 2);
        else if (l.rfind("H:", 0) == 0 && H == 0) H = std::atof(l.c_str() + 2);
        if (page > 0 && H > 0) break;
    }
    if (page > 0) {
        res["ok"] = true; res["page"] = page; res["x"] = (h > 0 ? h : x); res["y"] = (v > 0 ? v : y);
        res["w"] = (W > 0 ? W : 120.0); res["h"] = (H > 0 ? H : 14.0);
    } else { res["error"] = "no synctex match"; res["raw"] = out; }
    return res;
}

Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || pdfPath.empty() || page < 1) { res["error"] = "synctex binary or pdf unavailable"; return res; }
    std::wstring workDir = fs::path(pdfPath).parent_path().wstring();
    wchar_t specBuf[128]; std::swprintf(specBuf, std::size(specBuf), L"%d:%.2f:%.2f:", page, x, y);
    std::wstring cmd = quoteArg(tc.synctex) + L" edit -o " + quoteArg(std::wstring(specBuf) + fs::path(pdfPath).filename().wstring());
    std::string out; DWORD code = 1;
    if (!runSimpleProcessCapture(cmd, workDir, out, code, 6000)) { res["error"] = "failed to spawn synctex"; return res; }
    std::istringstream iss(out); std::string l, input;
    bool inRes = false; int line = 0, col = 0;
    while (std::getline(iss, l)) {
        if (!l.empty() && l.back() == '\r') l.pop_back();
        if (l == "SyncTeX result begin") { inRes = true; continue; }
        if (l == "SyncTeX result end") break;
        if (!inRes) continue;
        if (l.rfind("Input:", 0) == 0 && input.empty()) input = trimStr(l.substr(6));
        else if (l.rfind("Line:", 0) == 0 && !line) line = std::atoi(l.c_str() + 5);
        else if (l.rfind("Column:", 0) == 0) col = std::atoi(l.c_str() + 7);
    }
    if (!input.empty() && line > 0) {
        std::error_code ec;
        fs::path p = fs::path(ansiOrUtf8ToWide(input));
        if (p.is_relative()) p = fs::path(workDir) / p;
        fs::path canon = fs::weakly_canonical(p, ec);
        res["ok"] = true; res["file"] = wideToUtf8((ec ? p : canon).wstring()); res["line"] = line; res["col"] = std::max(0, col);
    } else { res["error"] = "no inverse synctex match"; res["raw"] = out; }
    return res;
}

CompileManager::~CompileManager() { stopCompile(); if (m_worker.joinable()) m_worker.join(); }

void CompileManager::stopCompile() {
    m_cancelRequested.store(true);
    std::lock_guard<std::mutex> lk(m_mutex);
    if (m_activeJob) TerminateJobObject(m_activeJob, 1);
}

bool CompileManager::startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine,
                                  bool writeBackToDocDir, std::function<void(const std::string&)> onLogChunk,
                                  std::function<void(const CompileResult&)> onDone) {
    if (m_running.exchange(true)) return false;
    m_cancelRequested.store(false);
    if (m_worker.joinable()) m_worker.join();

    m_worker = std::thread([this, tc, activeFile, requestedEngine, writeBackToDocDir, onLogChunk = std::move(onLogChunk), onDone = std::move(onDone)]() {
        auto t0 = std::chrono::steady_clock::now();
        CompileResult res;
        std::wstring rootFile; std::string engine;
        detectRootAndEngine(activeFile, requestedEngine, rootFile, engine);
        res.engine = engine; res.rootPath = wideToUtf8(rootFile);
        std::wstring exe = (engine == "xelatex") ? tc.xelatex : (engine == "lualatex") ? tc.lualatex : (engine == "latexmk") ? tc.latexmk : tc.pdflatex;
        if (exe.empty()) {
            res.log = "TeX compiler executable not found for engine: " + engine + "\n";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        fs::path rootP(rootFile), workDir = rootP.parent_path(), cacheDir = workDir / L".texline-cache";
        std::error_code ec; fs::create_directories(cacheDir, ec);
        std::wstring cmdLine = quoteArg(exe) + (engine == "latexmk" ? L" -pdf" : L"") +
            L" -synctex=1 -interaction=nonstopmode -file-line-error " +
            (engine == "latexmk" ? L"-outdir=" : L"-output-directory=") + quoteArg(cacheDir.wstring()) + L" " + quoteArg(rootP.filename().wstring());

        HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
        if (!hJob) { res.log = "Failed creating compiler job object\n"; m_running.store(false); if (onDone) onDone(res); return; }
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{}; jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        HANDLE hRead = nullptr, hWrite = nullptr;
        if (!CreatePipe(&hRead, &hWrite, &sa, 0)) { CloseHandle(hJob); res.log = "Failed creating compiler output pipe\n"; m_running.store(false); if (onDone) onDone(res); return; }
        SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);
        HANDLE hInNul = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        HANDLE inheritList[2] = {hWrite, hInNul != INVALID_HANDLE_VALUE ? hInNul : hWrite};
        DWORD inheritCnt = (hInNul != INVALID_HANDLE_VALUE) ? 2 : 1;
        STARTUPINFOEXW siex{}; siex.StartupInfo.cb = sizeof(siex);
        siex.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; siex.StartupInfo.wShowWindow = SW_HIDE;
        siex.StartupInfo.hStdOutput = hWrite; siex.StartupInfo.hStdError = hWrite;
        siex.StartupInfo.hStdInput = (hInNul != INVALID_HANDLE_VALUE) ? hInNul : nullptr;
        SIZE_T attrSize = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
        std::vector<char> attrBuf(attrSize);
        siex.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuf.data());
        bool attrOk = InitializeProcThreadAttributeList(siex.lpAttributeList, 1, 0, &attrSize) &&
                      UpdateProcThreadAttribute(siex.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritList, inheritCnt * sizeof(HANDLE), nullptr, nullptr);
        PROCESS_INFORMATION pi{};
        BOOL started = attrOk && CreateProcessW(nullptr, cmdLine.data(), nullptr, nullptr, TRUE,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, workDir.wstring().c_str(), &siex.StartupInfo, &pi);
        if (attrOk) DeleteProcThreadAttributeList(siex.lpAttributeList);
        CloseHandle(hWrite);
        if (hInNul != INVALID_HANDLE_VALUE) CloseHandle(hInNul);
        if (!started) {
            CloseHandle(hRead); CloseHandle(hJob);
            res.log = "Failed to launch TeX compiler: " + wideToUtf8(cmdLine) + "\n";
            m_running.store(false); if (onDone) onDone(res); return;
        }
        bool assigned = AssignProcessToJobObject(hJob, pi.hProcess) != FALSE;
        bool preCancelled = false;
        {
            std::lock_guard<std::mutex> lk(m_mutex);
            preCancelled = m_cancelRequested.load();
            if (assigned && !preCancelled) m_activeJob = hJob;
        }
        if (!assigned || preCancelled) {
            TerminateProcess(pi.hProcess, 1);
            if (assigned) TerminateJobObject(hJob, 1);
            CloseHandle(hRead); CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(hJob);
            res.cancelled = preCancelled;
            if (!assigned) res.log = "Failed assigning compiler to job object\n";
            m_running.store(false); if (onDone) onDone(res); return;
        }
        ResumeThread(pi.hThread);

        char buf[4096]; DWORD nRead = 0;
        while (ReadFile(hRead, buf, sizeof(buf), &nRead, nullptr) && nRead > 0) {
            std::string chunk(buf, nRead); res.log.append(chunk); if (onLogChunk) onLogChunk(chunk);
        }
        WaitForSingleObject(pi.hProcess, INFINITE);
        DWORD exitCode = 1; GetExitCodeProcess(pi.hProcess, &exitCode);
        CloseHandle(hRead); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
        { std::lock_guard<std::mutex> lk(m_mutex); if (m_activeJob == hJob) m_activeJob = nullptr; }
        if (hJob) CloseHandle(hJob);

        res.exitCode = (int)exitCode; res.cancelled = m_cancelRequested.load();
        res.durationMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        fs::path builtPdf = cacheDir / (rootP.stem().wstring() + L".pdf"), builtSync = cacheDir / (rootP.stem().wstring() + L".synctex.gz");
        fs::path targetPdf = workDir / (rootP.stem().wstring() + L".pdf"), targetSync = workDir / (rootP.stem().wstring() + L".synctex.gz");
        if (!res.cancelled && fs::is_regular_file(builtPdf, ec)) {
            if (writeBackToDocDir) {
                fs::copy_file(builtPdf, targetPdf, fs::copy_options::overwrite_existing, ec);
                res.pdfPath = wideToUtf8((!ec ? targetPdf : builtPdf).wstring());
                if (fs::is_regular_file(builtSync, ec)) fs::copy_file(builtSync, targetSync, fs::copy_options::overwrite_existing, ec);
            } else res.pdfPath = wideToUtf8(builtPdf.wstring());
        }
        res.diagnostics = parseTexDiagnostics(res.log, res.rootPath);
        res.ok = (!res.cancelled && exitCode == 0 && !res.pdfPath.empty());
        m_running.store(false);
        if (onDone) onDone(res);
    });
    return true;
}

} // namespace texline
