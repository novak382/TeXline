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
    tc.bibtex = findExeOnPath(L"bibtex.exe", dirs);
    tc.biber = findExeOnPath(L"biber.exe", dirs);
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

std::vector<Diagnostic> parseTexDiagnostics(const std::string& log, const std::string& defaultFile) {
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

Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y, const std::wstring& fallbackDocDir) {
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
        if (p.is_relative()) {
            fs::path cand = fs::path(workDir) / p;
            if (!fs::is_regular_file(cand, ec) && !fallbackDocDir.empty()) {
                fs::path fb = fs::path(fallbackDocDir) / p;
                if (fs::is_regular_file(fb, ec)) cand = fb;
            }
            p = cand;
        }
        if (fs::is_regular_file(p, ec)) {
            fs::path canon = fs::weakly_canonical(p, ec);
            res["ok"] = true; res["file"] = wideToUtf8((ec ? p : canon).wstring()); res["line"] = line; res["col"] = std::max(0, col);
        } else {
            res["error"] = "synctex target file does not exist locally";
            res["raw"] = input;
        }
    } else { res["error"] = "no inverse synctex match"; res["raw"] = out; }
    return res;
}

bool isRedirectingReparsePointW(const std::wstring& path) {
    if (path.empty()) return false;
    DWORD attr = GetFileAttributesW(path.c_str());
    if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_REPARSE_POINT) == 0) return false;
    std::wstring trimmed = path;
    while (trimmed.size() > 3 && (trimmed.back() == L'\\' || trimmed.back() == L'/')) trimmed.pop_back();
    WIN32_FIND_DATAW fd{};
    HANDLE h = FindFirstFileW(trimmed.c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return true; // Fail closed if reparse tag cannot be inspected
    DWORD tag = fd.dwReserved0;
    FindClose(h);
    // Allow Windows Cloud Files API placeholders (OneDrive / Dropbox Files-On-Demand: IO_REPARSE_TAG_CLOUD* = 0x9000xxxx)
    if ((tag & 0xFFFF0000U) == 0x90000000U) return false;
    return true;
}

static std::wstring workDirHashHexW(const std::wstring& workDir) {
    std::error_code ec;
    fs::path normP = fs::weakly_canonical(fs::path(workDir), ec);
    std::wstring key = (ec ? fs::path(workDir).lexically_normal() : normP).wstring();
    std::replace(key.begin(), key.end(), L'/', L'\\');
    std::transform(key.begin(), key.end(), key.begin(), ::towlower);
    while (key.size() > 3 && key.back() == L'\\') key.pop_back();
    uint64_t h = 14695981039346656037ULL;
    for (wchar_t c : key) { h ^= (uint64_t)c; h *= 1099511628211ULL; }
    wchar_t hexBuf[24]{};
    std::swprintf(hexBuf, std::size(hexBuf), L"%016llx", (unsigned long long)h);
    return hexBuf;
}

std::wstring resolveBuildCacheDirW(const std::wstring& workDir, const std::wstring& userDataDir, bool isolateLocalCache) {
    if (!isolateLocalCache || userDataDir.empty()) {
        return (fs::path(workDir) / L".texline-cache").wstring();
    }
    return (fs::path(userDataDir) / L"build-cache" / workDirHashHexW(workDir)).wstring();
}

std::wstring resolveSyncHistoryDirW(const std::wstring& workDir, const std::wstring& userDataDir) {
    if (!userDataDir.empty()) {
        return (fs::path(userDataDir) / L"sync-history" / workDirHashHexW(workDir)).wstring();
    }
    return (fs::path(workDir) / L".texline-cache" / L"sync-history").wstring();
}

bool copyFileAtomicWithRetry(const std::wstring& srcPath, const std::wstring& dstPath, std::string* outError) {
    std::error_code ec;
    fs::path src(srcPath), dst(dstPath);
    if (!fs::is_regular_file(src, ec) || isRedirectingReparsePointW(src.wstring())) {
        if (outError) *outError = "Source file missing or symlinked";
        return false;
    }
    if (fs::exists(dst, ec) && isRedirectingReparsePointW(dst.wstring())) {
        if (outError) *outError = "Refused overwriting symlinked destination file";
        return false;
    }
    fs::path dstDir = dst.parent_path();
    if (!dstDir.empty() && isRedirectingReparsePointW(dstDir.wstring())) {
        if (outError) *outError = "Refused writing into symlinked directory";
        return false;
    }
    static std::atomic<uint64_t> cpSeq{0};
    fs::path tmp = dst;
    tmp += L".texline." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++cpSeq) + L".tmp";
    HANDLE hSrc = INVALID_HANDLE_VALUE;
    DWORD lastErr = 0;
    for (int attempt = 0; attempt < 6; ++attempt) {
        hSrc = CreateFileW(src.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (hSrc != INVALID_HANDLE_VALUE) break;
        lastErr = GetLastError();
        if (lastErr != ERROR_SHARING_VIOLATION && lastErr != ERROR_LOCK_VIOLATION && lastErr != ERROR_ACCESS_DENIED) break;
        Sleep(120 + attempt * 100);
    }
    if (hSrc == INVALID_HANDLE_VALUE) {
        if (outError) *outError = "Failed opening source file (Win32 error " + std::to_string(lastErr) + ")";
        return false;
    }
    HANDLE hTmp = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hTmp == INVALID_HANDLE_VALUE) {
        lastErr = GetLastError();
        CloseHandle(hSrc);
        if (outError) *outError = "Failed creating exclusive staging file (Win32 error " + std::to_string(lastErr) + ")";
        return false;
    }
    bool copied = true;
    char buf[65536];
    DWORD rd = 0;
    while (ReadFile(hSrc, buf, sizeof(buf), &rd, nullptr)) {
        if (rd == 0) break;
        DWORD off = 0;
        while (off < rd) {
            DWORD wr = 0;
            if (!WriteFile(hTmp, buf + off, rd - off, &wr, nullptr) || wr == 0) { copied = false; lastErr = GetLastError(); break; }
            off += wr;
        }
        if (!copied) break;
    }
    if (copied && !FlushFileBuffers(hTmp)) { copied = false; lastErr = GetLastError(); }
    CloseHandle(hSrc);
    CloseHandle(hTmp);
    if (!copied) {
        DeleteFileW(tmp.c_str());
        if (outError) *outError = "Failed staging target file (Win32 error " + std::to_string(lastErr) + ")";
        return false;
    }
    for (int attempt = 0; attempt < 6; ++attempt) {
        if (MoveFileExW(tmp.c_str(), dst.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return true;
        lastErr = GetLastError();
        if (lastErr != ERROR_SHARING_VIOLATION && lastErr != ERROR_LOCK_VIOLATION && lastErr != ERROR_ACCESS_DENIED) break;
        Sleep(120 + attempt * 100);
    }
    DeleteFileW(tmp.c_str());
    if (outError) *outError = "Target file is temporarily locked by sync client or viewer (Win32 error " + std::to_string(lastErr) + ")";
    return false;
}

static uint64_t fnv1aUpdate(uint64_t h, const void* data, size_t len) {
    const auto* p = static_cast<const unsigned char*>(data);
    for (size_t i = 0; i < len; ++i) { h ^= p[i]; h *= 1099511628211ULL; }
    return h;
}

static std::string fnv1aHex(uint64_t h) {
    char buf[24]; std::snprintf(buf, sizeof(buf), "%016llx", (unsigned long long)h); return buf;
}

static std::string readTextFileLimited(const fs::path& p, size_t maxBytes = 2 * 1024 * 1024) {
    std::error_code ec;
    if (!fs::is_regular_file(p, ec)) return {};
    auto sz = fs::file_size(p, ec);
    if (ec || sz == 0 || sz > maxBytes) return {};
    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return {};
    std::ostringstream oss; oss << ifs.rdbuf(); return oss.str();
}

static void writeTextFileSimple(const fs::path& p, const std::string& content) {
    std::ofstream ofs(p, std::ios::binary | std::ios::trunc);
    if (ofs) ofs.write(content.data(), (std::streamsize)content.size());
}

static void hashFileStat(uint64_t& h, const fs::path& p) {
    std::error_code ec;
    if (!fs::is_regular_file(p, ec)) { const char miss = 0; h = fnv1aUpdate(h, &miss, 1); return; }
    auto sz = fs::file_size(p, ec);
    auto mt = fs::last_write_time(p, ec).time_since_epoch().count();
    h = fnv1aUpdate(h, &sz, sizeof(sz));
    h = fnv1aUpdate(h, &mt, sizeof(mt));
}

static std::string computeAuxGroupSig(const fs::path& cacheDir, const std::wstring& stem) {
    uint64_t h = 14695981039346656037ULL;
    bool any = false;
    static const wchar_t* kExts[] = {L".aux", L".toc", L".lof", L".lot", L".out", L".nav", L".snm", L".idx"};
    std::vector<fs::path> subAux;
    for (const wchar_t* ext : kExts) {
        fs::path fp = cacheDir / (stem + ext);
        std::string txt = readTextFileLimited(fp);
        if (!txt.empty()) {
            any = true;
            std::string tag = wideToUtf8(ext);
            h = fnv1aUpdate(h, tag.data(), tag.size());
            h = fnv1aUpdate(h, txt.data(), txt.size());
            if (std::wstring(ext) == L".aux") {
                std::istringstream iss(txt); std::string line;
                while (std::getline(iss, line)) {
                    auto pos = line.find("\\@input{");
                    if (pos != std::string::npos) {
                        auto end = line.find('}', pos + 8);
                        if (end != std::string::npos && end > pos + 8) subAux.push_back(cacheDir / utf8ToWide(line.substr(pos + 8, end - pos - 8)));
                    }
                }
            }
        }
    }
    for (const auto& sp : subAux) {
        std::string txt = readTextFileLimited(sp);
        if (!txt.empty()) { any = true; h = fnv1aUpdate(h, txt.data(), txt.size()); }
    }
    return any ? fnv1aHex(h) : std::string();
}

static bool isSafeRelativeAuxSubpath(const std::string& raw, fs::path& outRel) {
    std::string s = trimStr(raw);
    if (s.empty() || s.size() > 260) return false;
    if (s.find(':') != std::string::npos || s[0] == '/' || s[0] == '\\') return false;
    fs::path rel = fs::path(utf8ToWide(s)).lexically_normal();
    if (rel.empty() || rel.is_absolute()) return false;
    for (const auto& part : rel) {
        if (part == L".." || part == L".") return false;
    }
    outRel = rel;
    return true;
}

Json readAuxGroupTexts(const std::wstring& pdfPath, const std::wstring& docDir, const std::wstring& userDataDir) {
    Json res = Json::object();
    Json arr = Json::array();
    if (pdfPath.empty()) { res["ok"] = false; res["auxTexts"] = std::move(arr); return res; }

    std::error_code ec;
    fs::path pdfP(pdfPath);
    std::wstring stem = pdfP.stem().wstring();
    if (stem.empty()) { res["ok"] = false; res["auxTexts"] = std::move(arr); return res; }

    std::wstring effDocDir = !docDir.empty() ? docDir : pdfP.parent_path().wstring();
    std::vector<fs::path> searchDirs;
    auto pushDir = [&](const fs::path& d) {
        if (d.empty()) return;
        std::wstring low = d.wstring();
        std::transform(low.begin(), low.end(), low.begin(), ::towlower);
        for (const auto& existing : searchDirs) {
            std::wstring elow = existing.wstring();
            std::transform(elow.begin(), elow.end(), elow.begin(), ::towlower);
            if (elow == low) return;
        }
        searchDirs.push_back(d);
    };

    pushDir(pdfP.parent_path());
    if (!effDocDir.empty()) {
        pushDir(fs::path(resolveBuildCacheDirW(effDocDir, userDataDir, true)));
        pushDir(fs::path(resolveBuildCacheDirW(effDocDir, userDataDir, false)));
        pushDir(fs::path(effDocDir));
    }

    fs::path chosenDir;
    fs::path rootAux;
    fs::file_time_type newestTime{};
    bool foundAny = false;
    for (const auto& dir : searchDirs) {
        if (isRedirectingReparsePointW(dir.wstring())) continue;
        fs::path cand = dir / (stem + L".aux");
        if (fs::is_regular_file(cand, ec) && !isRedirectingReparsePointW(cand.wstring())) {
            auto mt = fs::last_write_time(cand, ec);
            if (!foundAny || (!ec && mt > newestTime)) {
                foundAny = true;
                newestTime = mt;
                chosenDir = dir;
                rootAux = cand;
            }
        }
    }

    if (!foundAny) {
        res["ok"] = false;
        res["auxTexts"] = std::move(arr);
        return res;
    }

    std::vector<std::pair<fs::path, int>> queue;
    std::vector<std::wstring> visited;
    auto markVisited = [&](const fs::path& p) -> bool {
        std::wstring low = p.lexically_normal().wstring();
        std::transform(low.begin(), low.end(), low.begin(), ::towlower);
        for (const auto& v : visited) if (v == low) return false;
        visited.push_back(std::move(low));
        return true;
    };

    if (markVisited(rootAux)) queue.push_back({rootAux, 0});
    size_t idx = 0;
    while (idx < queue.size() && arr.arr.size() < 24) {
        auto [curPath, depth] = queue[idx++];
        if (isRedirectingReparsePointW(curPath.wstring())) continue;
        std::string txt = readTextFileLimited(curPath, 2 * 1024 * 1024);
        if (txt.empty()) continue;
        arr.arr.push_back(Json(txt));
        if (depth >= 3) continue;
        std::istringstream iss(txt);
        std::string line;
        while (std::getline(iss, line)) {
            size_t pos = 0;
            while ((pos = line.find("\\@input{", pos)) != std::string::npos) {
                auto end = line.find('}', pos + 8);
                if (end == std::string::npos) break;
                fs::path rel;
                if (end > pos + 8 && isSafeRelativeAuxSubpath(line.substr(pos + 8, end - pos - 8), rel)) {
                    fs::path subPath = chosenDir / rel;
                    if (fs::is_regular_file(subPath, ec) && markVisited(subPath)) {
                        queue.push_back({subPath, depth + 1});
                    }
                }
                pos = end + 1;
            }
        }
    }

    res["ok"] = !arr.arr.empty();
    res["auxDir"] = wideToUtf8(chosenDir.wstring());
    res["auxTexts"] = std::move(arr);
    return res;
}

enum class BibKind { None, Bibtex, Biber };
struct BibNeedInfo { BibKind kind = BibKind::None; std::string sig; bool bblExists = false; };

static BibNeedInfo inspectBibNeed(const fs::path& workDir, const fs::path& cacheDir, const std::wstring& stem,
                                  const std::string& passLog, fs::file_time_type minBcfTime) {
    BibNeedInfo info;
    std::error_code ec;
    fs::path bblPath = cacheDir / (stem + L".bbl");
    info.bblExists = fs::is_regular_file(bblPath, ec) && fs::file_size(bblPath, ec) > 0;

    fs::path bcfPath = cacheDir / (stem + L".bcf");
    if (fs::is_regular_file(bcfPath, ec) && fs::file_size(bcfPath, ec) > 0) {
        auto bcfMt = fs::last_write_time(bcfPath, ec);
        bool freshBcf = (!ec && bcfMt >= minBcfTime) || passLog.find("biblatex") != std::string::npos || passLog.find("Biber") != std::string::npos;
        if (freshBcf) {
            std::string bcf = readTextFileLimited(bcfPath);
            if (bcf.find("<bcf:controlfile") != std::string::npos &&
                (bcf.find("<bcf:citekey") != std::string::npos || bcf.find("<bcf:datasource") != std::string::npos)) {
                info.kind = BibKind::Biber;
                uint64_t h = 14695981039346656037ULL;
                h = fnv1aUpdate(h, "biber:", 6);
                h = fnv1aUpdate(h, bcf.data(), bcf.size());
                static const std::regex dsRe(R"(<bcf:datasource[^>]*>([^<]+)</bcf:datasource>)");
                for (std::sregex_iterator it(bcf.begin(), bcf.end(), dsRe), end; it != end; ++it) {
                    std::string raw = trimStr((*it)[1].str());
                    if (raw.empty()) continue;
                    fs::path bp = workDir / utf8ToWide(raw);
                    if (!fs::is_regular_file(bp, ec)) bp = workDir / utf8ToWide(raw + ".bib");
                    hashFileStat(h, bp);
                }
                info.sig = fnv1aHex(h);
                return info;
            }
        }
    }

    fs::path auxPath = cacheDir / (stem + L".aux");
    std::string auxTxt = readTextFileLimited(auxPath);
    if (!auxTxt.empty()) {
        std::vector<std::string> allAux = {auxTxt};
        {
            std::istringstream iss(auxTxt); std::string line;
            while (std::getline(iss, line)) {
                auto pos = line.find("\\@input{");
                if (pos != std::string::npos) {
                    auto end = line.find('}', pos + 8);
                    if (end != std::string::npos && end > pos + 8) {
                        std::string sub = readTextFileLimited(cacheDir / utf8ToWide(line.substr(pos + 8, end - pos - 8)));
                        if (!sub.empty()) allAux.push_back(std::move(sub));
                    }
                }
            }
        }
        bool hasBibData = false, hasCitationOrStyle = false;
        uint64_t h = 14695981039346656037ULL;
        h = fnv1aUpdate(h, "bibtex:", 7);
        std::vector<std::string> bibNames;
        for (const auto& txt : allAux) {
            std::istringstream iss(txt); std::string line;
            while (std::getline(iss, line)) {
                std::string t = trimStr(line);
                if (t.rfind("\\bibdata{", 0) == 0) {
                    hasBibData = true;
                    h = fnv1aUpdate(h, t.data(), t.size());
                    auto end = t.find('}', 9);
                    if (end != std::string::npos && end > 9) {
                        std::istringstream bss(t.substr(9, end - 9)); std::string nm;
                        while (std::getline(bss, nm, ',')) { nm = trimStr(nm); if (!nm.empty()) bibNames.push_back(nm); }
                    }
                } else if (t.rfind("\\citation{", 0) == 0 || t.rfind("\\bibstyle{", 0) == 0) {
                    hasCitationOrStyle = true;
                    h = fnv1aUpdate(h, t.data(), t.size());
                }
            }
        }
        if (hasBibData && hasCitationOrStyle) {
            for (const auto& nm : bibNames) {
                fs::path bp = workDir / utf8ToWide(nm);
                if (!fs::is_regular_file(bp, ec)) bp = workDir / utf8ToWide(nm + ".bib");
                hashFileStat(h, bp);
            }
            info.kind = BibKind::Bibtex;
            info.sig = fnv1aHex(h);
        }
    }
    return info;
}

static bool hasExplicitRerunWarning(const std::string& log) {
    static const char* kTriggers[] = {
        "Rerun to get cross-references right",
        "Rerun to get citations correct",
        "Rerun to get outlines right",
        "Rerun to get the",
        "Label(s) may have changed",
        "Please rerun LaTeX",
        "Please rerun XeLaTeX",
        "Please rerun LuaLaTeX",
        "Rerun LaTeX",
        "Table widths have changed",
    };
    for (const char* s : kTriggers) if (log.find(s) != std::string::npos) return true;
    return false;
}

static bool hasFatalTexError(const std::string& log, DWORD exitCode, const fs::path& builtPdf) {
    std::error_code ec;
    if (exitCode == 0) return false;
    if (!fs::is_regular_file(builtPdf, ec)) return true;
    return log.find("! Emergency stop") != std::string::npos || log.find("Fatal error occurred") != std::string::npos;
}

static std::vector<wchar_t> buildEnvBlockPrepend(const std::vector<std::pair<std::wstring, std::wstring>>& prepends) {
    struct Entry { std::wstring key, upper, val; };
    std::vector<Entry> entries;
    auto toUp = [](std::wstring s) { for (auto& c : s) c = (wchar_t)towupper(c); return s; };
    if (LPWCH raw = GetEnvironmentStringsW()) {
        for (const wchar_t* p = raw; *p; p += wcslen(p) + 1) {
            std::wstring s(p);
            size_t eq = s.find(L'=', s.size() > 1 && s[0] == L'=' ? 1 : 0);
            if (eq == std::wstring::npos) continue;
            std::wstring k = s.substr(0, eq);
            entries.push_back({k, toUp(k), s.substr(eq + 1)});
        }
        FreeEnvironmentStringsW(raw);
    }
    for (const auto& kv : prepends) {
        std::wstring up = toUp(kv.first);
        bool found = false;
        for (auto& e : entries) {
            if (e.upper == up) {
                e.val = kv.second + L";" + e.val;
                if (e.val.empty() || e.val.back() != L';') e.val += L";";
                found = true; break;
            }
        }
        if (!found) entries.push_back({kv.first, up, kv.second + L";;"});
    }
    std::sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) { return a.upper < b.upper; });
    std::vector<wchar_t> block;
    for (const auto& e : entries) {
        std::wstring line = e.key + L"=" + e.val;
        block.insert(block.end(), line.begin(), line.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    return block;
}

CompileManager::~CompileManager() { stopCompile(); if (m_worker.joinable()) m_worker.join(); }

void CompileManager::stopCompile() {
    m_cancelRequested.store(true);
    std::lock_guard<std::mutex> lk(m_mutex);
    if (m_activeJob) TerminateJobObject(m_activeJob, 1);
}

bool CompileManager::runStep(const std::wstring& cmdLine, const std::wstring& workDir, const std::vector<wchar_t>* envBlock,
                             std::string& outLog, DWORD& outExitCode, const std::function<void(const std::string&)>& onLogChunk) {
    outExitCode = 1;
    if (m_cancelRequested.load()) return false;
    HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
    if (!hJob) { outLog = "Failed creating compiler job object\n"; return false; }
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{}; jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE hRead = nullptr, hWrite = nullptr;
    if (!CreatePipe(&hRead, &hWrite, &sa, 0)) { CloseHandle(hJob); outLog = "Failed creating compiler output pipe\n"; return false; }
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
    std::wstring cmd = cmdLine;
    DWORD flags = CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | (envBlock ? CREATE_UNICODE_ENVIRONMENT : 0);
    LPVOID envPtr = envBlock ? const_cast<wchar_t*>(envBlock->data()) : nullptr;
    BOOL started = attrOk && CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, TRUE, flags, envPtr,
        workDir.empty() ? nullptr : workDir.c_str(), &siex.StartupInfo, &pi);
    if (attrOk) DeleteProcThreadAttributeList(siex.lpAttributeList);
    CloseHandle(hWrite);
    if (hInNul != INVALID_HANDLE_VALUE) CloseHandle(hInNul);
    if (!started) {
        CloseHandle(hRead); CloseHandle(hJob);
        outLog = "Failed to launch process: " + wideToUtf8(cmdLine) + "\n";
        return false;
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
        if (!assigned) outLog = "Failed assigning compiler to job object\n";
        return false;
    }
    ResumeThread(pi.hThread);

    char buf[4096]; DWORD nRead = 0;
    while (ReadFile(hRead, buf, sizeof(buf), &nRead, nullptr) && nRead > 0) {
        std::string chunk(buf, nRead); outLog.append(chunk); if (onLogChunk) onLogChunk(chunk);
    }
    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &outExitCode);
    CloseHandle(hRead); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    { std::lock_guard<std::mutex> lk(m_mutex); if (m_activeJob == hJob) m_activeJob = nullptr; }
    if (hJob) CloseHandle(hJob);
    return !m_cancelRequested.load();
}

bool CompileManager::startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine,
                                  bool writeBackToDocDir, const std::wstring& userDataDir, bool isolateLocalCache, bool includeSynctex,
                                  std::function<void(const std::string&)> onLogChunk,
                                  std::function<void(const CompileResult&)> onDone, std::function<void(const std::string&)> onPhase,
                                  std::function<bool(const std::wstring&)> checkSyncDir) {
    if (m_running.exchange(true)) return false;
    m_cancelRequested.store(false);
    if (m_worker.joinable()) m_worker.join();
    if (onPhase) onPhase("tex1");

    m_worker = std::thread([this, tc, activeFile, requestedEngine, writeBackToDocDir, userDataDir, isolateLocalCache, includeSynctex,
                            onLogChunk = std::move(onLogChunk), onDone = std::move(onDone), onPhase = std::move(onPhase),
                            checkSyncDir = std::move(checkSyncDir)]() {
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
        fs::path rootP(rootFile), workDir = rootP.parent_path();
        bool effectiveIsolate = isolateLocalCache || (checkSyncDir && checkSyncDir(workDir.wstring()));
        fs::path cacheDir(resolveBuildCacheDirW(workDir.wstring(), userDataDir, effectiveIsolate));
        std::wstring stem = rootP.stem().wstring();
        std::error_code ec;
        if (isRedirectingReparsePointW(cacheDir.wstring()) || (!cacheDir.parent_path().empty() && isRedirectingReparsePointW(cacheDir.parent_path().wstring()))) {
            res.log = "Refused symlinked build cache directory\n";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        fs::create_directories(cacheDir, ec);
        // Pre-create subdirectories for \include{sub/ch} so TeX -output-directory can write sub/ch.aux cleanly
        if (effectiveIsolate) {
            std::string rootText = readTextFileLimited(rootP, 2 * 1024 * 1024);
            static const std::regex incRe(R"(\\include\{([^}\r\n]+)\})");
            for (std::sregex_iterator it(rootText.begin(), rootText.end(), incRe), end; it != end; ++it) {
                std::string rel = (*it)[1].str();
                if (rel.find("..") != std::string::npos || rel.empty() || rel[0] == '/' || rel[0] == '\\' || rel.find(':') != std::string::npos) continue;
                fs::path sub = fs::path(utf8ToWide(rel)).parent_path();
                if (!sub.empty()) {
                    fs::path subCache = cacheDir / sub;
                    if (!isRedirectingReparsePointW(subCache.wstring())) fs::create_directories(subCache, ec);
                }
            }
        }
        res.cacheDir = wideToUtf8(cacheDir.wstring());
        fs::path builtPdf = cacheDir / (stem + L".pdf"), builtSync = cacheDir / (stem + L".synctex.gz");
        fs::path targetPdf = workDir / (stem + L".pdf"), targetSync = workDir / (stem + L".synctex.gz");
        res.syncPdfPath = wideToUtf8(targetPdf.wstring());
        std::wstring cacheArg = cacheDir.wstring();
        std::replace(cacheArg.begin(), cacheArg.end(), L'\\', L'/');
        std::wstring texCmd = quoteArg(exe) + (engine == "latexmk" ? L" -pdf" : L"") +
            L" -synctex=1 -interaction=nonstopmode -file-line-error " +
            (engine == "latexmk" ? L"-outdir=" : L"-output-directory=") + quoteArg(cacheArg) + L" " + quoteArg(rootP.filename().wstring());

        auto emitHeader = [&](const std::string& hdr) {
            std::string line = "\n=== " + hdr + " ===\n";
            res.log.append(line); if (onLogChunk) onLogChunk(line);
        };

        fs::file_time_type minBcfTime = fs::file_time_type::clock::now() - std::chrono::seconds(2);
        bool hadPriorBuiltPdf = fs::is_regular_file(builtPdf, ec);
        fs::file_time_type priorPdfTime{};
        if (hadPriorBuiltPdf) priorPdfTime = fs::last_write_time(builtPdf, ec);
        std::string prevAuxSig = computeAuxGroupSig(cacheDir, stem);
        std::string lastTexLog;
        std::string bibErrMsg;
        DWORD exitCode = 1;
        int texPasses = 0;

        std::string pass1Log;
        bool stepOk = runStep(texCmd, workDir.wstring(), nullptr, pass1Log, exitCode, onLogChunk);
        res.log.append(pass1Log);
        lastTexLog = pass1Log;
        texPasses = 1;

        if (stepOk && engine != "latexmk" && !hasFatalTexError(pass1Log, exitCode, builtPdf)) {
            bool bibRan = false;
            BibNeedInfo bib = inspectBibNeed(workDir, cacheDir, stem, pass1Log, minBcfTime);
            fs::path bibSigPath = cacheDir / (stem + L".texline-bib.sig");
            std::string savedBibSig = trimStr(readTextFileLimited(bibSigPath, 1024));
            bool explicitBibReq = (pass1Log.find("Please (re)run Biber") != std::string::npos ||
                                   pass1Log.find("Please (re)run BibTeX") != std::string::npos);
            if (bib.kind != BibKind::None && (!bib.bblExists || bib.sig != savedBibSig || explicitBibReq)) {
                std::wstring binDir = fs::path(exe).parent_path().wstring();
                auto resolveTool = [&](const std::wstring& primary, const wchar_t* name) -> std::wstring {
                    if (!primary.empty()) return primary;
                    fs::path cand = fs::path(binDir) / name;
                    return fs::is_regular_file(cand, ec) ? cand.wstring() : std::wstring();
                };
                std::wstring bibExe = (bib.kind == BibKind::Biber) ? resolveTool(tc.biber, L"biber.exe") : resolveTool(tc.bibtex, L"bibtex.exe");
                if (!bibExe.empty()) {
                    std::string toolTag = (bib.kind == BibKind::Biber) ? "biber" : "bibtex";
                    res.bibTool = toolTag;
                    if (onPhase) onPhase(toolTag);
                    emitHeader("TeXline Smart Compile · " + toolTag);
                    std::string bibLog; DWORD bibExit = 1;
                    bool bibOk = false;
                    if (bib.kind == BibKind::Biber) {
                        fs::path bcfPath = cacheDir / (stem + L".bcf");
                        std::wstring bcfArg = fs::is_regular_file(bcfPath, ec) ? bcfPath.wstring() : stem;
                        std::wstring bCmd = quoteArg(bibExe) + L" --input-directory " + quoteArg(workDir.wstring()) +
                            L" --output-directory " + quoteArg(cacheDir.wstring()) + L" " + quoteArg(bcfArg);
                        bibOk = runStep(bCmd, workDir.wstring(), nullptr, bibLog, bibExit, onLogChunk);
                    } else {
                        auto envBlock = buildEnvBlockPrepend({{L"BIBINPUTS", workDir.wstring()}, {L"BSTINPUTS", workDir.wstring()}});
                        std::wstring bCmd = quoteArg(bibExe) + L" " + quoteArg(stem);
                        bibOk = runStep(bCmd, cacheDir.wstring(), &envBlock, bibLog, bibExit, onLogChunk);
                    }
                    res.log.append(bibLog);
                    if (!bibOk && m_cancelRequested.load()) stepOk = false;
                    else {
                        if (bibExit == 0) writeTextFileSimple(bibSigPath, bib.sig);
                        else if ((bib.kind == BibKind::Biber && bibExit != 0) || (bib.kind == BibKind::Bibtex && bibExit >= 2)) {
                            bibErrMsg = toolTag + " exited with code " + std::to_string(bibExit) + " (check compile log)";
                        }
                        bibRan = true;
                    }
                }
            }

            std::string curAuxSig = computeAuxGroupSig(cacheDir, stem);
            constexpr int kMaxPasses = 4;
            bool needNext = stepOk && (bibRan || curAuxSig != prevAuxSig || hasExplicitRerunWarning(lastTexLog));
            while (needNext && texPasses < kMaxPasses && !m_cancelRequested.load()) {
                prevAuxSig = curAuxSig;
                ++texPasses;
                if (onPhase) onPhase("tex" + std::to_string(texPasses));
                emitHeader("TeXline Smart Compile · Pass " + std::to_string(texPasses));
                std::string nextLog;
                if (!runStep(texCmd, workDir.wstring(), nullptr, nextLog, exitCode, onLogChunk)) { res.log.append(nextLog); break; }
                res.log.append(nextLog);
                lastTexLog = std::move(nextLog);
                if (hasFatalTexError(lastTexLog, exitCode, builtPdf)) break;
                curAuxSig = computeAuxGroupSig(cacheDir, stem);
                needNext = (curAuxSig != prevAuxSig || hasExplicitRerunWarning(lastTexLog));
            }
        }

        res.passes = texPasses;
        res.exitCode = (int)exitCode; res.cancelled = m_cancelRequested.load();
        res.durationMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        if (!res.cancelled && fs::is_regular_file(builtPdf, ec)) {
            std::error_code tec;
            fs::file_time_type curPdfTime = fs::last_write_time(builtPdf, tec);
            bool freshPdf = (exitCode == 0) || !hadPriorBuiltPdf || (!tec && curPdfTime != priorPdfTime);
            if (freshPdf) {
                res.localPdfPath = wideToUtf8(builtPdf.wstring());
                if (exitCode == 0) {
                    // Snapshot exact source that produced this PDF inside disposable build-cache
                    copyFileAtomicWithRetry(rootFile, (cacheDir / (stem + L".built-source.tex")).wstring());
                }
                // Never auto-publish a failed compile into the sync folder
                if (writeBackToDocDir && exitCode == 0) {
                    bool copied = copyFileAtomicWithRetry(builtPdf.wstring(), targetPdf.wstring());
                    if (copied) {
                        res.wroteBack = true;
                        res.pdfPath = wideToUtf8(targetPdf.wstring());
                        if (includeSynctex && fs::is_regular_file(builtSync, ec)) {
                            copyFileAtomicWithRetry(builtSync.wstring(), targetSync.wstring());
                        }
                        // Save durable last-published snapshot outside disposable build-cache
                        fs::path histDir(resolveSyncHistoryDirW(workDir.wstring(), userDataDir));
                        fs::path snapDir = histDir / L"last-published";
                        if (!isRedirectingReparsePointW(histDir.wstring()) && !isRedirectingReparsePointW(snapDir.wstring())) {
                            fs::create_directories(snapDir, ec);
                            fs::path snapTex = snapDir / (stem + L".tex");
                            fs::path builtSrc = cacheDir / (stem + L".built-source.tex");
                            copyFileAtomicWithRetry(fs::is_regular_file(builtSrc, ec) ? builtSrc.wstring() : rootFile, snapTex.wstring());
                            Json meta = Json::object();
                            meta["publishedAt"] = (double)std::chrono::duration_cast<std::chrono::milliseconds>(
                                std::chrono::system_clock::now().time_since_epoch()).count();
                            meta["rootPath"] = res.rootPath;
                            writeTextFileSimple(snapDir / (stem + L".meta.json"), meta.dump());
                        }
                    } else {
                        res.pdfPath = wideToUtf8(builtPdf.wstring());
                    }
                } else {
                    res.pdfPath = wideToUtf8(builtPdf.wstring());
                }
            }
        }
        res.diagnostics = parseTexDiagnostics(lastTexLog, res.rootPath);
        if (!bibErrMsg.empty()) res.diagnostics.push_back({res.rootPath, 1, "warning", bibErrMsg});
        res.ok = (!res.cancelled && exitCode == 0 && !res.pdfPath.empty());
        m_running.store(false);
        if (onDone) onDone(res);
    });
    return true;
}

} // namespace texline
