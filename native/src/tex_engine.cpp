#include "tex_engine.h"
#include <shlwapi.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cwctype>
#include <filesystem>
#include <fstream>
#include <limits>
#include <sstream>
#include <unordered_set>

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
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::string buf(maxBytes, '\0');
    size_t total = 0;
    while (total < maxBytes) {
        DWORD rd = 0, req = (DWORD)std::min<size_t>(maxBytes - total, 16384);
        if (!ReadFile(h, buf.data() + total, req, &rd, nullptr) || rd == 0) break;
        total += rd;
    }
    CloseHandle(h);
    buf.resize(total);
    return buf;
}

static std::string_view trimSv(std::string_view s) {
    while (!s.empty() && std::isspace((unsigned char)s.front())) s.remove_prefix(1);
    while (!s.empty() && std::isspace((unsigned char)s.back())) s.remove_suffix(1);
    return s;
}

static std::string trimStr(std::string s) {
    auto ns = [](unsigned char ch) { return !std::isspace(ch); };
    s.erase(s.begin(), std::find_if(s.begin(), s.end(), ns));
    s.erase(std::find_if(s.rbegin(), s.rend(), ns).base(), s.end());
    return s;
}

static bool parsePositiveIntSv(std::string_view sv, int& outVal) {
    if (sv.empty()) return false;
    int v = 0;
    for (char c : sv) {
        if (c < '0' || c > '9') return false;
        if (v > 100000000) return false;
        v = v * 10 + (c - '0');
    }
    outVal = v;
    return true;
}

static int findInputLineNumber(std::string_view sv) {
    constexpr std::string_view kNeedle = "on input line ";
    size_t pos = sv.find(kNeedle);
    if (pos == std::string_view::npos) return 0;
    pos += kNeedle.size();
    size_t end = pos;
    while (end < sv.size() && sv[end] >= '0' && sv[end] <= '9') ++end;
    int ln = 0;
    return (end > pos && parsePositiveIntSv(sv.substr(pos, end - pos), ln)) ? ln : 0;
}

static bool parseFileLineErrorSv(std::string_view raw, std::string& outFile, int& outLine, std::string& outMsg) {
    std::string_view sv = raw;
    while (!sv.empty() && (sv.front() == ' ' || sv.front() == '\t')) sv.remove_prefix(1);
    if (sv.size() < 7) return false;
    static constexpr std::string_view kExts[] = {".tex:", ".sty:", ".cls:", ".bbl:", ".aux:"};
    size_t minSearch = (sv.size() > 2 && std::isalpha((unsigned char)sv[0]) && sv[1] == ':') ? 2 : 0;
    size_t bestColon = std::string_view::npos;
    for (std::string_view ext : kExts) {
        size_t p = sv.find(ext, minSearch);
        if (p != std::string_view::npos) {
            size_t cPos = p + ext.size() - 1;
            if (bestColon == std::string_view::npos || cPos < bestColon) bestColon = cPos;
        }
    }
    if (bestColon == std::string_view::npos || bestColon <= minSearch) return false;
    // Reject extra colons in filename path segment (other than drive letter at index 1)
    if (sv.substr(minSearch, bestColon - minSearch).find(':') != std::string_view::npos) return false;
    size_t numStart = bestColon + 1;
    size_t numEnd = numStart;
    while (numEnd < sv.size() && sv[numEnd] >= '0' && sv[numEnd] <= '9') ++numEnd;
    if (numEnd == numStart || numEnd >= sv.size() || sv[numEnd] != ':') return false;
    int ln = 0;
    if (!parsePositiveIntSv(sv.substr(numStart, numEnd - numStart), ln)) return false;
    std::string_view msg = trimSv(sv.substr(numEnd + 1));
    if (msg.empty()) return false;
    outFile.assign(sv.data(), bestColon);
    outLine = ln;
    outMsg.assign(msg.data(), msg.size());
    return true;
}

static bool parseTexWarningSv(std::string_view sv, std::string& outPrefix, std::string& outMsg) {
    if (sv.size() < 15) return false;
    size_t warnPos = std::string_view::npos;
    if (sv.rfind("LaTeX", 0) == 0) {
        size_t p = 5;
        if (p >= sv.size() || !std::isspace((unsigned char)sv[p])) return false;
        while (p < sv.size() && std::isspace((unsigned char)sv[p])) ++p;
        if (sv.substr(p).rfind("Warning:", 0) != 0) return false;
        outPrefix = "LaTeX";
        warnPos = p + 8;
    } else if (sv.rfind("Package ", 0) == 0 || sv.rfind("Class ", 0) == 0) {
        size_t kindEnd = sv.find(' ');
        size_t nameStart = kindEnd;
        while (nameStart < sv.size() && std::isspace((unsigned char)sv[nameStart])) ++nameStart;
        size_t nameEnd = nameStart;
        while (nameEnd < sv.size() && !std::isspace((unsigned char)sv[nameEnd])) ++nameEnd;
        if (nameEnd == nameStart) return false;
        size_t p = nameEnd;
        if (p >= sv.size() || !std::isspace((unsigned char)sv[p])) return false;
        while (p < sv.size() && std::isspace((unsigned char)sv[p])) ++p;
        if (sv.substr(p).rfind("Warning:", 0) != 0) return false;
        outPrefix.assign(sv.data(), nameEnd);
        warnPos = p + 8;
    } else {
        return false;
    }
    std::string_view msg = trimSv(sv.substr(warnPos));
    if (msg.empty()) return false;
    outMsg.assign(msg.data(), msg.size());
    return true;
}

bool detectLatexmkPhaseFromLine(std::string_view line, int& ioTexPass, CompilePhaseEvent& outEv) {
    line = trimSv(line);
    if (line.size() < 10) return false;
    auto asciiLower = [](std::string_view s, char* dst, size_t cap) -> std::string_view {
        size_t n = std::min(s.size(), cap);
        for (size_t i = 0; i < n; ++i) {
            unsigned char c = (unsigned char)s[i];
            dst[i] = (c >= 'A' && c <= 'Z') ? (char)(c + 32) : (char)c;
        }
        return std::string_view(dst, n);
    };

    // Standard latexmk pass banner: "Latexmk: Run number 2 of rule 'pdflatex'" / "'biber main'"
    constexpr std::string_view kRunMarker = "Run number ";
    size_t rp = line.find(kRunMarker);
    if (rp != std::string_view::npos) {
        size_t numStart = rp + kRunMarker.size();
        size_t numEnd = numStart;
        while (numEnd < line.size() && line[numEnd] >= '0' && line[numEnd] <= '9') ++numEnd;
        int runNum = 0;
        if (numEnd > numStart && parsePositiveIntSv(line.substr(numStart, numEnd - numStart), runNum)) {
            constexpr std::string_view kRuleMarker = " of rule '";
            size_t rulePos = line.find(kRuleMarker, numEnd);
            if (rulePos != std::string_view::npos) {
                size_t rs = rulePos + kRuleMarker.size();
                size_t re = line.find('\'', rs);
                std::string_view ruleRaw = (re == std::string_view::npos) ? line.substr(rs) : line.substr(rs, re - rs);
                char lowBuf[96];
                std::string_view rule = asciiLower(ruleRaw, lowBuf, sizeof(lowBuf));
                if (rule.rfind("biber", 0) == 0 || rule.find(" biber") != std::string_view::npos) {
                    outEv = {"bib", "biber", "biber", "latexmk", std::max(1, ioTexPass)};
                    return true;
                }
                if (rule.rfind("bibtex", 0) == 0 || rule.find(" bibtex") != std::string_view::npos) {
                    outEv = {"bib", "bibtex", "bibtex", "latexmk", std::max(1, ioTexPass)};
                    return true;
                }
                if (rule.find("xelatex") != std::string_view::npos ||
                    rule.find("lualatex") != std::string_view::npos ||
                    rule.find("pdflatex") != std::string_view::npos ||
                    rule.rfind("latex", 0) == 0) {
                    int pass = std::max(1, runNum);
                    ioTexPass = std::max(ioTexPass, pass);
                    std::string tool = (rule.find("xelatex") != std::string_view::npos) ? "xelatex"
                        : (rule.find("lualatex") != std::string_view::npos) ? "lualatex" : "pdflatex";
                    outEv = {pass <= 1 ? "pass1" : "pass2", "tex" + std::to_string(pass), std::move(tool), "latexmk", pass};
                    return true;
                }
            }
        }
    }

    // Fallback when latexmk logs "Running 'biber ...'" or "Running 'bibtex ...'"
    if (line.rfind("Running '", 0) == 0) {
        std::string_view cmd = line.substr(9);
        while (!cmd.empty() && (cmd.front() == ' ' || cmd.front() == '"')) cmd.remove_prefix(1);
        size_t sp = cmd.find_first_of(" '\"");
        if (sp != std::string_view::npos) cmd = cmd.substr(0, sp);
        size_t slash = cmd.find_last_of("/\\");
        if (slash != std::string_view::npos) cmd = cmd.substr(slash + 1);
        char lowBuf[48];
        std::string_view tok = asciiLower(cmd, lowBuf, sizeof(lowBuf));
        if (tok.size() > 4 && tok.substr(tok.size() - 4) == ".exe") tok.remove_suffix(4);
        if (tok == "biber") {
            outEv = {"bib", "biber", "biber", "latexmk", std::max(1, ioTexPass)};
            return true;
        }
        if (tok == "bibtex") {
            outEv = {"bib", "bibtex", "bibtex", "latexmk", std::max(1, ioTexPass)};
            return true;
        }
    }
    return false;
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
    out.reserve(32);
    size_t pos = 0, total = log.size();
    std::string fFile, fMsg, wPref, wMsg;
    while (pos < total && out.size() < 120) {
        size_t nl = log.find('\n', pos);
        size_t end = (nl == std::string::npos) ? total : nl;
        std::string_view sv(log.data() + pos, end - pos);
        pos = (nl == std::string::npos) ? total : (nl + 1);
        if (!sv.empty() && sv.back() == '\r') sv.remove_suffix(1);
        if (sv.empty()) continue;

        if (sv.size() >= 2 && sv[0] == '!' && sv[1] == ' ') {
            std::string_view msg = trimSv(sv.substr(2));
            if (!msg.empty()) {
                std::string mStr(msg.data(), msg.size());
                if (out.empty() || out.back().message.find(mStr) == std::string::npos) {
                    out.push_back({defaultFile, 0, "error", std::move(mStr)});
                }
            }
            continue;
        }
        int errLine = 0;
        if (sv.find(':') != std::string_view::npos && parseFileLineErrorSv(sv, fFile, errLine, fMsg)) {
            out.push_back({std::move(fFile), errLine, "error", std::move(fMsg)});
            continue;
        }
        if ((sv[0] == 'L' || sv[0] == 'P' || sv[0] == 'C') &&
            sv.find("Warning:") != std::string_view::npos &&
            parseTexWarningSv(sv, wPref, wMsg)) {
            int ln = findInputLineNumber(sv);
            out.push_back({defaultFile, ln, "warning", wPref + " Warning: " + wMsg});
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
    buf.reserve(4096);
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

static std::wstring toLowerWide(std::wstring s) {
    for (wchar_t& c : s) c = (wchar_t)::towlower(c);
    return s;
}

static bool statRegularFileW(const std::wstring& path, uint64_t& outWriteTime, uint64_t& outSize, bool rejectReparse = true) {
    if (path.empty()) return false;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) return false;
    if (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return false;
    if (rejectReparse && isRedirectingReparsePointAttrW(path, fad.dwFileAttributes)) return false;
    outWriteTime = (uint64_t(fad.ftLastWriteTime.dwHighDateTime) << 32) | fad.ftLastWriteTime.dwLowDateTime;
    outSize = (uint64_t(fad.nFileSizeHigh) << 32) | fad.nFileSizeLow;
    return true;
}

static double parseDoubleSv(std::string_view sv) {
    sv = trimSv(sv);
    if (sv.empty()) return 0.0;
    char buf[64];
    size_t n = std::min(sv.size(), sizeof(buf) - 1);
    std::memcpy(buf, sv.data(), n);
    buf[n] = '\0';
    return std::strtod(buf, nullptr);
}

static int parseIntSv(std::string_view sv) {
    sv = trimSv(sv);
    if (sv.empty()) return 0;
    char buf[32];
    size_t n = std::min(sv.size(), sizeof(buf) - 1);
    std::memcpy(buf, sv.data(), n);
    buf[n] = '\0';
    return std::atoi(buf);
}

static bool resolveSynctexStampW(const fs::path& pdfP, uint64_t& outMtime, uint64_t& outSize) {
    fs::path dir = pdfP.parent_path();
    std::wstring stem = pdfP.stem().wstring();
    if (stem.empty()) return false;
    if (statRegularFileW((dir / (stem + L".synctex.gz")).wstring(), outMtime, outSize, false)) return true;
    if (statRegularFileW((dir / (stem + L".synctex")).wstring(), outMtime, outSize, false)) return true;
    return false;
}

namespace {
struct SynctexFwdCacheEntry {
    std::wstring pdfKey, texKey;
    uint64_t mtime = 0, size = 0;
    int line = 0, col = 0;
    Json res;
};
struct SynctexInvCacheEntry {
    std::wstring pdfKey, fbKey;
    uint64_t mtime = 0, size = 0;
    int page = 0, x100 = 0, y100 = 0;
    Json res;
};
std::mutex g_synctexCacheMu;
std::vector<SynctexFwdCacheEntry> g_synctexFwdCache;
std::vector<SynctexInvCacheEntry> g_synctexInvCache;
constexpr size_t kMaxSynctexCacheEntries = 32;
} // namespace

Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || texPath.empty() || pdfPath.empty()) { res["error"] = "synctex binary or paths unavailable"; return res; }
    fs::path pdfP(pdfPath);
    uint64_t syncMtime = 0, syncSize = 0;
    if (!resolveSynctexStampW(pdfP, syncMtime, syncSize)) { res["error"] = "no synctex match"; return res; }

    const int normLine = std::max(1, line), normCol = std::max(0, col);
    const std::wstring pdfKey = toLowerWide(pdfPath);
    const std::wstring texKey = toLowerWide(texPath);
    {
        std::lock_guard<std::mutex> lk(g_synctexCacheMu);
        for (size_t i = 0; i < g_synctexFwdCache.size(); ++i) {
            const auto& e = g_synctexFwdCache[i];
            if (e.line == normLine && e.col == normCol && e.mtime == syncMtime && e.size == syncSize &&
                e.pdfKey == pdfKey && e.texKey == texKey) {
                Json hit = e.res;
                if (i != 0) std::rotate(g_synctexFwdCache.begin(), g_synctexFwdCache.begin() + i, g_synctexFwdCache.begin() + i + 1);
                return hit;
            }
        }
    }

    std::wstring workDir = pdfP.parent_path().wstring();
    std::wstring texArg = texPath;
    {
        std::wstring normWork = workDir, normTex = texPath;
        std::replace(normWork.begin(), normWork.end(), L'/', L'\\');
        std::replace(normTex.begin(), normTex.end(), L'/', L'\\');
        while (normWork.size() > 3 && normWork.back() == L'\\') normWork.pop_back();
        if (normTex.size() > normWork.size() + 1 &&
            _wcsnicmp(normTex.c_str(), normWork.c_str(), normWork.size()) == 0 &&
            normTex[normWork.size()] == L'\\') {
            texArg = normTex.substr(normWork.size() + 1);
        }
    }
    std::wstring spec = std::to_wstring(normLine) + L":" + std::to_wstring(normCol) + L":" + texArg;
    std::wstring cmd = quoteArg(tc.synctex) + L" view -i " + quoteArg(spec) + L" -o " + quoteArg(pdfP.filename().wstring());
    std::string out; DWORD code = 1;
    if (!runSimpleProcessCapture(cmd, workDir, out, code, 6000)) { res["error"] = "failed to spawn synctex"; return res; }
    bool inRes = false; int page = 0; double h = 0, v = 0, W = 0, H = 0, x = 0, y = 0;
    size_t pos = 0, total = out.size();
    while (pos < total) {
        size_t nl = out.find('\n', pos);
        size_t end = (nl == std::string::npos) ? total : nl;
        std::string_view l(out.data() + pos, end - pos);
        pos = (nl == std::string::npos) ? total : (nl + 1);
        if (!l.empty() && l.back() == '\r') l.remove_suffix(1);
        if (l == "SyncTeX result begin") { inRes = true; continue; }
        if (l == "SyncTeX result end") break;
        if (!inRes) continue;
        if (l.rfind("Page:", 0) == 0 && !page) page = parseIntSv(l.substr(5));
        else if (l.rfind("x:", 0) == 0 && x == 0) x = parseDoubleSv(l.substr(2));
        else if (l.rfind("y:", 0) == 0 && y == 0) y = parseDoubleSv(l.substr(2));
        else if (l.rfind("h:", 0) == 0 && h == 0) h = parseDoubleSv(l.substr(2));
        else if (l.rfind("v:", 0) == 0 && v == 0) v = parseDoubleSv(l.substr(2));
        else if (l.rfind("W:", 0) == 0 && W == 0) W = parseDoubleSv(l.substr(2));
        else if (l.rfind("H:", 0) == 0 && H == 0) H = parseDoubleSv(l.substr(2));
        if (page > 0 && H > 0) break;
    }
    if (page > 0) {
        res["ok"] = true; res["page"] = page; res["x"] = (h > 0 ? h : x); res["y"] = (v > 0 ? v : y);
        res["w"] = (W > 0 ? W : 120.0); res["h"] = (H > 0 ? H : 14.0);
        std::lock_guard<std::mutex> lk(g_synctexCacheMu);
        g_synctexFwdCache.erase(std::remove_if(g_synctexFwdCache.begin(), g_synctexFwdCache.end(), [&](const SynctexFwdCacheEntry& e) {
            return e.pdfKey == pdfKey && (e.mtime != syncMtime || e.size != syncSize || (e.texKey == texKey && e.line == normLine && e.col == normCol));
        }), g_synctexFwdCache.end());
        g_synctexFwdCache.insert(g_synctexFwdCache.begin(), SynctexFwdCacheEntry{pdfKey, texKey, syncMtime, syncSize, normLine, normCol, res});
        if (g_synctexFwdCache.size() > kMaxSynctexCacheEntries) g_synctexFwdCache.pop_back();
    } else { res["error"] = "no synctex match"; res["raw"] = std::move(out); }
    return res;
}

Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y, const std::wstring& fallbackDocDir) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || pdfPath.empty() || page < 1) { res["error"] = "synctex binary or pdf unavailable"; return res; }
    fs::path pdfP(pdfPath);
    uint64_t syncMtime = 0, syncSize = 0;
    if (!resolveSynctexStampW(pdfP, syncMtime, syncSize)) { res["error"] = "no inverse synctex match"; return res; }

    const int x100 = (int)std::llround(x * 100.0), y100 = (int)std::llround(y * 100.0);
    const std::wstring pdfKey = toLowerWide(pdfPath);
    const std::wstring fbKey = toLowerWide(fallbackDocDir);
    {
        std::lock_guard<std::mutex> lk(g_synctexCacheMu);
        for (size_t i = 0; i < g_synctexInvCache.size(); ++i) {
            const auto& e = g_synctexInvCache[i];
            if (e.page == page && e.x100 == x100 && e.y100 == y100 && e.mtime == syncMtime && e.size == syncSize &&
                e.pdfKey == pdfKey && e.fbKey == fbKey) {
                Json hit = e.res;
                if (i != 0) std::rotate(g_synctexInvCache.begin(), g_synctexInvCache.begin() + i, g_synctexInvCache.begin() + i + 1);
                return hit;
            }
        }
    }

    std::wstring workDir = pdfP.parent_path().wstring();
    wchar_t specBuf[128]; std::swprintf(specBuf, std::size(specBuf), L"%d:%.2f:%.2f:", page, x, y);
    std::wstring cmd = quoteArg(tc.synctex) + L" edit -o " + quoteArg(std::wstring(specBuf) + pdfP.filename().wstring());
    std::string out; DWORD code = 1;
    if (!runSimpleProcessCapture(cmd, workDir, out, code, 6000)) { res["error"] = "failed to spawn synctex"; return res; }
    std::string input;
    bool inRes = false, hasCol = false; int line = 0, col = 0;
    size_t pos = 0, total = out.size();
    while (pos < total) {
        size_t nl = out.find('\n', pos);
        size_t end = (nl == std::string::npos) ? total : nl;
        std::string_view l(out.data() + pos, end - pos);
        pos = (nl == std::string::npos) ? total : (nl + 1);
        if (!l.empty() && l.back() == '\r') l.remove_suffix(1);
        if (l == "SyncTeX result begin") { inRes = true; continue; }
        if (l == "SyncTeX result end") break;
        if (!inRes) continue;
        if (l.rfind("Input:", 0) == 0 && input.empty()) {
            std::string_view v = trimSv(l.substr(6));
            input.assign(v.data(), v.size());
        } else if (l.rfind("Line:", 0) == 0 && !line) {
            line = parseIntSv(l.substr(5));
        } else if (l.rfind("Column:", 0) == 0 && !hasCol) {
            col = parseIntSv(l.substr(7));
            hasCol = true;
        }
        if (!input.empty() && line > 0 && hasCol) break;
    }
    if (!input.empty() && line > 0) {
        std::error_code ec;
        fs::path p = fs::path(ansiOrUtf8ToWide(input)).lexically_normal();
        auto isRegW = [](const fs::path& q) {
            DWORD a = GetFileAttributesW(q.c_str());
            return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY) == 0;
        };
        if (p.is_relative()) {
            fs::path cand = (fs::path(workDir) / p).lexically_normal();
            if (!isRegW(cand) && !fallbackDocDir.empty()) {
                fs::path fb = (fs::path(fallbackDocDir) / p).lexically_normal();
                if (isRegW(fb)) cand = fb;
            }
            p = cand;
        }
        if (isRegW(p)) {
            fs::path canon = fs::weakly_canonical(p, ec);
            res["ok"] = true; res["file"] = wideToUtf8((ec ? p : canon).wstring()); res["line"] = line; res["col"] = std::max(0, col);
            std::lock_guard<std::mutex> lk(g_synctexCacheMu);
            g_synctexInvCache.erase(std::remove_if(g_synctexInvCache.begin(), g_synctexInvCache.end(), [&](const SynctexInvCacheEntry& e) {
                return e.pdfKey == pdfKey && (e.mtime != syncMtime || e.size != syncSize || (e.page == page && e.x100 == x100 && e.y100 == y100 && e.fbKey == fbKey));
            }), g_synctexInvCache.end());
            g_synctexInvCache.insert(g_synctexInvCache.begin(), SynctexInvCacheEntry{pdfKey, fbKey, syncMtime, syncSize, page, x100, y100, res});
            if (g_synctexInvCache.size() > kMaxSynctexCacheEntries) g_synctexInvCache.pop_back();
        } else {
            res["error"] = "synctex target file does not exist locally";
            res["raw"] = std::move(input);
        }
    } else { res["error"] = "no inverse synctex match"; res["raw"] = std::move(out); }
    return res;
}

bool isRedirectingReparsePointAttrW(const std::wstring& path, DWORD attr) {
    if (path.empty() || attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_REPARSE_POINT) == 0) return false;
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

bool isRedirectingReparsePointW(const std::wstring& path) {
    if (path.empty()) return false;
    return isRedirectingReparsePointAttrW(path, GetFileAttributesW(path.c_str()));
}

bool readFileBytesFastW(const std::wstring& path, std::string& out, size_t maxBytes, bool rejectReparse) {
    if (path.empty()) return false;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) return false;
    if (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return false;
    if (rejectReparse && isRedirectingReparsePointAttrW(path, fad.dwFileAttributes)) return false;
    uint64_t approxSize = (uint64_t(fad.nFileSizeHigh) << 32) | fad.nFileSizeLow;
    if (approxSize > maxBytes) return false;

    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER li{};
    if (!GetFileSizeEx(h, &li) || li.QuadPart < 0 || (uint64_t)li.QuadPart > maxBytes) {
        CloseHandle(h);
        return false;
    }
    size_t expected = (size_t)li.QuadPart;
    if (expected == 0) {
        CloseHandle(h);
        out.clear();
        return true;
    }
    std::string buf;
    buf.resize(expected);
    size_t total = 0;
    while (total < expected) {
        DWORD rd = 0, chunk = (DWORD)std::min<size_t>(expected - total, 1024 * 1024);
        if (!ReadFile(h, buf.data() + total, chunk, &rd, nullptr)) { CloseHandle(h); return false; }
        if (rd == 0) break;
        total += rd;
    }
    buf.resize(total);
    // Drain any concurrent append while still respecting maxBytes strictly
    char tail[16384];
    DWORD extra = 0;
    while (ReadFile(h, tail, sizeof(tail), &extra, nullptr) && extra > 0) {
        if (total + extra > maxBytes) { CloseHandle(h); return false; }
        buf.append(tail, extra);
        total += extra;
    }
    CloseHandle(h);
    out = std::move(buf);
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

static std::string readTextFileLimited(const fs::path& p, size_t maxBytes = 2 * 1024 * 1024, bool rejectReparse = false) {
    std::string out;
    if (!readFileBytesFastW(p.wstring(), out, maxBytes, rejectReparse)) return {};
    return out;
}

static void writeTextFileSimple(const fs::path& p, const std::string& content) {
    std::ofstream ofs(p, std::ios::binary | std::ios::trunc);
    if (ofs) ofs.write(content.data(), (std::streamsize)content.size());
}

static void hashFileStat(uint64_t& h, const fs::path& p) {
    uint64_t mt = 0, sz = 0;
    if (!statRegularFileW(p.wstring(), mt, sz, false)) { const char miss = 0; h = fnv1aUpdate(h, &miss, 1); return; }
    h = fnv1aUpdate(h, &sz, sizeof(sz));
    h = fnv1aUpdate(h, &mt, sizeof(mt));
}

static bool isSafeRelativeAuxSubpath(std::string_view raw, fs::path& outRel) {
    std::string_view sv = trimSv(raw);
    if (sv.empty() || sv.size() > 260) return false;
    if (sv.find(':') != std::string_view::npos || sv[0] == '/' || sv[0] == '\\') return false;
    fs::path rel = fs::path(utf8ToWide(std::string(sv.data(), sv.size()))).lexically_normal();
    if (rel.empty() || rel.is_absolute()) return false;
    for (const auto& part : rel) {
        if (part == L".." || part == L".") return false;
    }
    outRel = std::move(rel);
    return true;
}

template <typename Fn>
static void scanAuxInputs(std::string_view auxTxt, Fn&& onRelPath) {
    size_t pos = 0;
    while ((pos = auxTxt.find("\\@input{", pos)) != std::string_view::npos) {
        size_t start = pos + 8;
        size_t end = auxTxt.find('}', start);
        if (end == std::string_view::npos) break;
        size_t nl = auxTxt.find_first_of("\r\n", start);
        if (nl == std::string_view::npos || nl > end) {
            if (end > start) onRelPath(auxTxt.substr(start, end - start));
        }
        pos = end + 1;
    }
}

static std::string computeAuxGroupSig(const fs::path& cacheDir, const std::wstring& stem) {
    uint64_t h = 14695981039346656037ULL;
    bool any = false;
    struct ExtEntry { const wchar_t* wext; const char* tag; size_t tagLen; };
    static constexpr ExtEntry kExts[] = {
        {L".aux", ".aux", 4}, {L".toc", ".toc", 4}, {L".lof", ".lof", 4}, {L".lot", ".lot", 4},
        {L".out", ".out", 4}, {L".nav", ".nav", 4}, {L".snm", ".snm", 4}, {L".idx", ".idx", 4},
    };
    std::vector<fs::path> subAux;
    for (size_t i = 0; i < std::size(kExts); ++i) {
        fs::path fp = cacheDir / (stem + kExts[i].wext);
        std::string txt = readTextFileLimited(fp);
        if (!txt.empty()) {
            any = true;
            h = fnv1aUpdate(h, kExts[i].tag, kExts[i].tagLen);
            h = fnv1aUpdate(h, txt.data(), txt.size());
            if (i == 0) {
                scanAuxInputs(txt, [&](std::string_view relRaw) {
                    fs::path rel;
                    if (isSafeRelativeAuxSubpath(relRaw, rel)) subAux.push_back(cacheDir / rel);
                });
            }
        }
    }
    for (const auto& sp : subAux) {
        std::string txt = readTextFileLimited(sp);
        if (!txt.empty()) { any = true; h = fnv1aUpdate(h, txt.data(), txt.size()); }
    }
    return any ? fnv1aHex(h) : std::string();
}

namespace {
struct AuxFileStamp {
    std::wstring path;
    uint64_t mtime = 0;
    uint64_t size = 0;
    bool present = true;
};
struct AuxGroupCacheEntry {
    std::wstring rootKey;
    std::string auxDirUtf8;
    std::vector<AuxFileStamp> stamps;
    std::vector<std::string> texts;
};
std::mutex g_auxCacheMu;
std::vector<AuxGroupCacheEntry> g_auxGroupCache;
constexpr size_t kMaxAuxCacheEntries = 4;
constexpr size_t kMaxAuxCacheGroupBytes = 4 * 1024 * 1024;
} // namespace

Json readAuxGroupTexts(const std::wstring& pdfPath, const std::wstring& docDir, const std::wstring& userDataDir) {
    Json res = Json::object();
    Json arr = Json::array();
    if (pdfPath.empty()) { res["ok"] = false; res["auxTexts"] = std::move(arr); return res; }

    fs::path pdfP(pdfPath);
    std::wstring stem = pdfP.stem().wstring();
    if (stem.empty()) { res["ok"] = false; res["auxTexts"] = std::move(arr); return res; }

    std::wstring effDocDir = !docDir.empty() ? docDir : pdfP.parent_path().wstring();
    std::vector<fs::path> searchDirs;
    std::vector<std::wstring> searchKeys;
    searchDirs.reserve(4); searchKeys.reserve(4);
    auto pushDir = [&](const fs::path& d) {
        if (d.empty()) return;
        std::wstring low = toLowerWide(d.wstring());
        for (const auto& existing : searchKeys) if (existing == low) return;
        searchKeys.push_back(std::move(low));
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
    uint64_t newestTime = 0, rootSize = 0;
    bool foundAny = false;
    const std::wstring auxFileName = stem + L".aux";
    for (const auto& dir : searchDirs) {
        DWORD dirAttr = GetFileAttributesW(dir.c_str());
        if (dirAttr == INVALID_FILE_ATTRIBUTES || (dirAttr & FILE_ATTRIBUTE_DIRECTORY) == 0) continue;
        if (isRedirectingReparsePointAttrW(dir.wstring(), dirAttr)) continue;
        fs::path cand = dir / auxFileName;
        uint64_t mt = 0, sz = 0;
        if (statRegularFileW(cand.wstring(), mt, sz, true)) {
            if (!foundAny || mt > newestTime) {
                foundAny = true;
                newestTime = mt;
                rootSize = sz;
                chosenDir = dir;
                rootAux = std::move(cand);
            }
        }
    }

    if (!foundAny) {
        res["ok"] = false;
        res["auxTexts"] = std::move(arr);
        return res;
    }

    const std::wstring rootKey = toLowerWide(rootAux.lexically_normal().wstring());
    // Fast stat-validated cache lookup (0 file reads when root & sub-aux stamps are unchanged)
    {
        std::vector<AuxFileStamp> candidateStamps;
        std::string cachedDir;
        std::vector<std::string> cachedTexts;
        bool hasEntry = false;
        {
            std::lock_guard<std::mutex> lk(g_auxCacheMu);
            for (const auto& entry : g_auxGroupCache) {
                if (entry.rootKey == rootKey && !entry.stamps.empty() &&
                    entry.stamps[0].mtime == newestTime && entry.stamps[0].size == rootSize) {
                    candidateStamps = entry.stamps;
                    cachedDir = entry.auxDirUtf8;
                    cachedTexts = entry.texts;
                    hasEntry = true;
                    break;
                }
            }
        }
        if (hasEntry) {
            bool allValid = true;
            for (size_t i = 1; i < candidateStamps.size(); ++i) {
                uint64_t mt = 0, sz = 0;
                bool existsNow = statRegularFileW(candidateStamps[i].path, mt, sz, true);
                if (existsNow != candidateStamps[i].present ||
                    (existsNow && (mt != candidateStamps[i].mtime || sz != candidateStamps[i].size))) {
                    allValid = false;
                    break;
                }
            }
            if (allValid) {
                arr.arr.reserve(cachedTexts.size());
                for (auto& t : cachedTexts) arr.arr.push_back(Json(std::move(t)));
                res["ok"] = !arr.arr.empty();
                res["auxDir"] = std::move(cachedDir);
                res["auxTexts"] = std::move(arr);
                return res;
            }
        }
    }

    std::vector<std::pair<fs::path, int>> queue;
    std::unordered_set<std::wstring> visited;
    std::vector<AuxFileStamp> stamps;
    stamps.reserve(8);
    auto markVisited = [&](const fs::path& p) -> bool {
        return visited.insert(toLowerWide(p.lexically_normal().wstring())).second;
    };

    if (markVisited(rootAux)) queue.push_back({rootAux, 0});
    size_t idx = 0, totalCachedBytes = 0;
    std::vector<std::string> rawTexts;
    while (idx < queue.size() && rawTexts.size() < 24) {
        auto [curPath, depth] = queue[idx++];
        std::wstring curW = curPath.wstring();
        uint64_t curMt = 0, curSz = 0;
        if (!statRegularFileW(curW, curMt, curSz, true)) {
            stamps.push_back({curW, 0, 0, false});
            continue;
        }
        stamps.push_back({curW, curMt, curSz, true});
        std::string txt;
        if (!readFileBytesFastW(curW, txt, 2 * 1024 * 1024, true) || txt.empty()) continue;
        if (depth < 3) {
            scanAuxInputs(txt, [&](std::string_view relRaw) {
                fs::path rel;
                if (isSafeRelativeAuxSubpath(relRaw, rel)) {
                    fs::path subPath = chosenDir / rel;
                    if (markVisited(subPath)) {
                        uint64_t smt = 0, ssz = 0;
                        if (statRegularFileW(subPath.wstring(), smt, ssz, true)) {
                            queue.push_back({std::move(subPath), depth + 1});
                        } else {
                            stamps.push_back({subPath.wstring(), 0, 0, false});
                        }
                    }
                }
            });
        }
        totalCachedBytes += txt.size();
        rawTexts.push_back(std::move(txt));
    }

    std::string auxDirUtf8 = wideToUtf8(chosenDir.wstring());
    if (!rawTexts.empty() && totalCachedBytes <= kMaxAuxCacheGroupBytes) {
        std::lock_guard<std::mutex> lk(g_auxCacheMu);
        g_auxGroupCache.erase(std::remove_if(g_auxGroupCache.begin(), g_auxGroupCache.end(), [&](const AuxGroupCacheEntry& e) {
            return e.rootKey == rootKey;
        }), g_auxGroupCache.end());
        g_auxGroupCache.insert(g_auxGroupCache.begin(), AuxGroupCacheEntry{rootKey, auxDirUtf8, std::move(stamps), rawTexts});
        if (g_auxGroupCache.size() > kMaxAuxCacheEntries) g_auxGroupCache.pop_back();
    }

    arr.arr.reserve(rawTexts.size());
    for (auto& t : rawTexts) arr.arr.push_back(Json(std::move(t)));
    res["ok"] = !arr.arr.empty();
    res["auxDir"] = std::move(auxDirUtf8);
    res["auxTexts"] = std::move(arr);
    return res;
}

enum class BibKind { None, Bibtex, Biber };
struct BibNeedInfo { BibKind kind = BibKind::None; std::string sig; bool bblExists = false; };

static BibNeedInfo inspectBibNeed(const fs::path& workDir, const fs::path& cacheDir, const std::wstring& stem,
                                  const std::string& passLog, uint64_t minBcfFileTime) {
    BibNeedInfo info;
    uint64_t bblMt = 0, bblSz = 0;
    info.bblExists = statRegularFileW((cacheDir / (stem + L".bbl")).wstring(), bblMt, bblSz, false) && bblSz > 0;

    fs::path bcfPath = cacheDir / (stem + L".bcf");
    uint64_t bcfMt = 0, bcfSz = 0;
    if (statRegularFileW(bcfPath.wstring(), bcfMt, bcfSz, false) && bcfSz > 0) {
        bool freshBcf = (bcfMt >= minBcfFileTime) || passLog.find("biblatex") != std::string::npos || passLog.find("Biber") != std::string::npos;
        if (freshBcf) {
            std::string bcf = readTextFileLimited(bcfPath);
            if (bcf.find("<bcf:controlfile") != std::string::npos &&
                (bcf.find("<bcf:citekey") != std::string::npos || bcf.find("<bcf:datasource") != std::string::npos)) {
                info.kind = BibKind::Biber;
                uint64_t h = 14695981039346656037ULL;
                h = fnv1aUpdate(h, "biber:", 6);
                h = fnv1aUpdate(h, bcf.data(), bcf.size());
                // Zero-regex scan for <bcf:datasource ...>file.bib</bcf:datasource>
                size_t pos = 0;
                constexpr std::string_view kOpenTag = "<bcf:datasource";
                constexpr std::string_view kCloseTag = "</bcf:datasource>";
                while ((pos = bcf.find(kOpenTag, pos)) != std::string::npos) {
                    size_t gt = bcf.find('>', pos + kOpenTag.size());
                    if (gt == std::string::npos) break;
                    size_t close = bcf.find(kCloseTag, gt + 1);
                    if (close == std::string::npos) break;
                    std::string_view raw = trimSv(std::string_view(bcf.data() + gt + 1, close - (gt + 1)));
                    if (!raw.empty() && raw.find('<') == std::string_view::npos) {
                        std::string rawStr(raw.data(), raw.size());
                        fs::path bp = workDir / utf8ToWide(rawStr);
                        uint64_t tmpMt = 0, tmpSz = 0;
                        if (!statRegularFileW(bp.wstring(), tmpMt, tmpSz, false)) bp = workDir / utf8ToWide(rawStr + ".bib");
                        hashFileStat(h, bp);
                    }
                    pos = close + kCloseTag.size();
                }
                info.sig = fnv1aHex(h);
                return info;
            }
        }
    }

    fs::path auxPath = cacheDir / (stem + L".aux");
    std::string auxTxt = readTextFileLimited(auxPath);
    if (!auxTxt.empty()) {
        std::vector<std::string> allAux;
        allAux.reserve(8);
        std::vector<fs::path> subPaths;
        scanAuxInputs(auxTxt, [&](std::string_view relRaw) {
            fs::path rel;
            if (isSafeRelativeAuxSubpath(relRaw, rel)) subPaths.push_back(cacheDir / rel);
        });
        allAux.push_back(std::move(auxTxt));
        for (const auto& sp : subPaths) {
            std::string sub = readTextFileLimited(sp);
            if (!sub.empty()) allAux.push_back(std::move(sub));
        }
        bool hasBibData = false, hasCitationOrStyle = false;
        uint64_t h = 14695981039346656037ULL;
        h = fnv1aUpdate(h, "bibtex:", 7);
        std::vector<std::string> bibNames;
        for (const auto& txt : allAux) {
            size_t pos = 0, total = txt.size();
            while (pos < total) {
                size_t nl = txt.find('\n', pos);
                size_t end = (nl == std::string::npos) ? total : nl;
                std::string_view t = trimSv(std::string_view(txt.data() + pos, end - pos));
                pos = (nl == std::string::npos) ? total : (nl + 1);
                if (t.rfind("\\bibdata{", 0) == 0) {
                    hasBibData = true;
                    h = fnv1aUpdate(h, t.data(), t.size());
                    auto bend = t.find('}', 9);
                    if (bend != std::string_view::npos && bend > 9) {
                        std::string_view list = t.substr(9, bend - 9);
                        size_t lp = 0;
                        while (lp <= list.size()) {
                            size_t comma = list.find(',', lp);
                            std::string_view nm = trimSv((comma == std::string_view::npos) ? list.substr(lp) : list.substr(lp, comma - lp));
                            if (!nm.empty()) bibNames.emplace_back(nm.data(), nm.size());
                            if (comma == std::string_view::npos) break;
                            lp = comma + 1;
                        }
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
                uint64_t tmpMt = 0, tmpSz = 0;
                if (!statRegularFileW(bp.wstring(), tmpMt, tmpSz, false)) bp = workDir / utf8ToWide(nm + ".bib");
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
                             std::string& outLog, DWORD& outExitCode, const std::function<void(const std::string&)>& onLogChunk,
                             const std::function<void(std::string_view)>& onLogLine) {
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

    outLog.reserve(16384);
    char buf[4096]; DWORD nRead = 0;
    std::string lineCarry;
    if (onLogLine) lineCarry.reserve(512);
    while (ReadFile(hRead, buf, sizeof(buf), &nRead, nullptr) && nRead > 0) {
        outLog.append(buf, nRead);
        if (onLogChunk) onLogChunk(std::string(buf, nRead));
        if (onLogLine) {
            size_t start = 0;
            for (size_t i = 0; i < nRead; ++i) {
                if (buf[i] == '\n') {
                    size_t len = i - start;
                    if (!lineCarry.empty()) {
                        lineCarry.append(buf + start, len);
                        if (!lineCarry.empty() && lineCarry.back() == '\r') lineCarry.pop_back();
                        onLogLine(lineCarry);
                        lineCarry.clear();
                    } else {
                        std::string_view sv(buf + start, len);
                        if (!sv.empty() && sv.back() == '\r') sv.remove_suffix(1);
                        onLogLine(sv);
                    }
                    start = i + 1;
                }
            }
            if (start < nRead) {
                if (lineCarry.size() + (nRead - start) <= 4096) lineCarry.append(buf + start, nRead - start);
                else lineCarry.clear();
            }
        }
    }
    if (onLogLine && !lineCarry.empty()) {
        if (lineCarry.back() == '\r') lineCarry.pop_back();
        onLogLine(lineCarry);
    }
    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &outExitCode);
    CloseHandle(hRead); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    { std::lock_guard<std::mutex> lk(m_mutex); if (m_activeJob == hJob) m_activeJob = nullptr; }
    if (hJob) CloseHandle(hJob);
    return !m_cancelRequested.load();
}

static uint64_t nowFileTime100ns() {
    FILETIME ft{};
    GetSystemTimeAsFileTime(&ft);
    return (uint64_t(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
}

bool CompileManager::startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine,
                                  bool writeBackToDocDir, const std::wstring& userDataDir, bool isolateLocalCache, bool includeSynctex,
                                  std::function<void(const std::string&)> onLogChunk,
                                  std::function<void(const CompileResult&)> onDone,
                                  std::function<void(const CompilePhaseEvent&)> onPhase,
                                  std::function<bool(const std::wstring&)> checkSyncDir) {
    if (m_running.exchange(true)) return false;
    m_cancelRequested.store(false);
    if (m_worker.joinable()) m_worker.join();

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
            std::unordered_set<std::wstring> createdSubs;
            size_t pos = 0, total = rootText.size();
            while (pos < total) {
                size_t nl = rootText.find('\n', pos);
                size_t end = (nl == std::string::npos) ? total : nl;
                std::string_view line(rootText.data() + pos, end - pos);
                pos = (nl == std::string::npos) ? total : (nl + 1);
                // Strip unescaped % comments so commented-out \include{...} never creates spurious dirs
                for (size_t i = 0; i < line.size(); ++i) {
                    if (line[i] == '%' && (i == 0 || line[i - 1] != '\\')) { line = line.substr(0, i); break; }
                }
                size_t ip = 0;
                while ((ip = line.find("\\include{", ip)) != std::string_view::npos) {
                    size_t s = ip + 9;
                    size_t e = line.find('}', s);
                    if (e == std::string_view::npos) break;
                    std::string_view rel = line.substr(s, e - s);
                    ip = e + 1;
                    if (rel.empty() || rel[0] == '/' || rel[0] == '\\' || rel.find("..") != std::string_view::npos || rel.find(':') != std::string_view::npos) continue;
                    fs::path sub = fs::path(utf8ToWide(std::string(rel.data(), rel.size()))).parent_path();
                    if (!sub.empty() && createdSubs.insert(toLowerWide(sub.wstring())).second) {
                        fs::path subCache = cacheDir / sub;
                        if (!isRedirectingReparsePointW(subCache.wstring())) fs::create_directories(subCache, ec);
                    }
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

        std::string lastPhaseKey;
        auto emitPhase = [&](const CompilePhaseEvent& ev) {
            if (!onPhase || m_cancelRequested.load()) return;
            std::string key = ev.phase + "|" + ev.rawPhase + "|" + std::to_string(ev.pass);
            if (key == lastPhaseKey) return;
            lastPhaseKey = std::move(key);
            onPhase(ev);
        };
        auto emitHeader = [&](const std::string& hdr) {
            std::string line = "\n=== " + hdr + " ===\n";
            res.log.append(line); if (onLogChunk) onLogChunk(line);
        };

        const uint64_t minBcfTime = nowFileTime100ns() - 20000000ULL; // 2 seconds in 100ns FILETIME units
        uint64_t priorPdfTime = 0, priorPdfSize = 0;
        bool hadPriorBuiltPdf = statRegularFileW(builtPdf.wstring(), priorPdfTime, priorPdfSize, false);
        std::string prevAuxSig = (engine == "latexmk") ? std::string() : computeAuxGroupSig(cacheDir, stem);
        std::string lastTexLog;
        std::string bibErrMsg;
        DWORD exitCode = 1;
        int texPasses = 1;

        emitPhase({"pass1", "tex1", engine, engine, 1});

        std::string pass1Log;
        std::function<void(std::string_view)> latexmkWatcher;
        if (engine == "latexmk") {
            latexmkWatcher = [&](std::string_view line) {
                CompilePhaseEvent pev;
                if (detectLatexmkPhaseFromLine(line, texPasses, pev)) {
                    if (pev.phase == "bib" && res.bibTool.empty()) res.bibTool = pev.tool;
                    emitPhase(pev);
                }
            };
        }
        bool stepOk = runStep(texCmd, workDir.wstring(), nullptr, pass1Log, exitCode, onLogChunk, latexmkWatcher);
        res.log.append(pass1Log);
        lastTexLog = std::move(pass1Log);

        if (stepOk && engine != "latexmk" && !hasFatalTexError(lastTexLog, exitCode, builtPdf)) {
            bool bibRan = false;
            BibNeedInfo bib = inspectBibNeed(workDir, cacheDir, stem, lastTexLog, minBcfTime);
            fs::path bibSigPath = cacheDir / (stem + L".texline-bib.sig");
            std::string savedBibSig = trimStr(readTextFileLimited(bibSigPath, 1024));
            bool explicitBibReq = (lastTexLog.find("Please (re)run Biber") != std::string::npos ||
                                   lastTexLog.find("Please (re)run BibTeX") != std::string::npos);
            if (bib.kind != BibKind::None && (!bib.bblExists || bib.sig != savedBibSig || explicitBibReq)) {
                std::wstring binDir = fs::path(exe).parent_path().wstring();
                auto resolveTool = [&](const std::wstring& primary, const wchar_t* name) -> std::wstring {
                    if (!primary.empty()) return primary;
                    fs::path cand = fs::path(binDir) / name;
                    uint64_t tMt = 0, tSz = 0;
                    return statRegularFileW(cand.wstring(), tMt, tSz, false) ? cand.wstring() : std::wstring();
                };
                std::wstring bibExe = (bib.kind == BibKind::Biber) ? resolveTool(tc.biber, L"biber.exe") : resolveTool(tc.bibtex, L"bibtex.exe");
                if (!bibExe.empty()) {
                    std::string toolTag = (bib.kind == BibKind::Biber) ? "biber" : "bibtex";
                    res.bibTool = toolTag;
                    emitPhase({"bib", toolTag, toolTag, engine, texPasses});
                    emitHeader("TeXline Smart Compile · " + toolTag);
                    std::string bibLog; DWORD bibExit = 1;
                    bool bibOk = false;
                    if (bib.kind == BibKind::Biber) {
                        fs::path bcfPath = cacheDir / (stem + L".bcf");
                        uint64_t tMt = 0, tSz = 0;
                        std::wstring bcfArg = statRegularFileW(bcfPath.wstring(), tMt, tSz, false) ? bcfPath.wstring() : stem;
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
                emitPhase({"pass2", "tex" + std::to_string(texPasses), engine, engine, texPasses});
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
        uint64_t curPdfTime = 0, curPdfSize = 0;
        if (!res.cancelled && statRegularFileW(builtPdf.wstring(), curPdfTime, curPdfSize, false)) {
            bool freshPdf = (exitCode == 0) || !hadPriorBuiltPdf || (curPdfTime != priorPdfTime);
            if (freshPdf) {
                res.localPdfPath = wideToUtf8(builtPdf.wstring());
                if (exitCode == 0) {
                    emitPhase({"sync", "sync", "synctex", engine, texPasses});
                    // Snapshot exact source that produced this PDF inside disposable build-cache
                    copyFileAtomicWithRetry(rootFile, (cacheDir / (stem + L".built-source.tex")).wstring());
                }
                // Never auto-publish a failed compile into the sync folder
                if (writeBackToDocDir && exitCode == 0) {
                    bool copied = copyFileAtomicWithRetry(builtPdf.wstring(), targetPdf.wstring());
                    if (copied) {
                        res.wroteBack = true;
                        res.pdfPath = wideToUtf8(targetPdf.wstring());
                        uint64_t syncMt = 0, syncSz = 0;
                        if (includeSynctex && statRegularFileW(builtSync.wstring(), syncMt, syncSz, false)) {
                            copyFileAtomicWithRetry(builtSync.wstring(), targetSync.wstring());
                        }
                        // Save durable last-published snapshot outside disposable build-cache
                        fs::path histDir(resolveSyncHistoryDirW(workDir.wstring(), userDataDir));
                        fs::path snapDir = histDir / L"last-published";
                        if (!isRedirectingReparsePointW(histDir.wstring()) && !isRedirectingReparsePointW(snapDir.wstring())) {
                            fs::create_directories(snapDir, ec);
                            fs::path snapTex = snapDir / (stem + L".tex");
                            fs::path builtSrc = cacheDir / (stem + L".built-source.tex");
                            uint64_t srcMt = 0, srcSz = 0;
                            copyFileAtomicWithRetry(statRegularFileW(builtSrc.wstring(), srcMt, srcSz, false) ? builtSrc.wstring() : rootFile, snapTex.wstring());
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
