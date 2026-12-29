#include "tex_engine.h"
#ifdef TEXLINE_WARM_DOCUMENT
#include <zlib.h>
#include <future>
#endif
#include "extra_ops.h"
#include <objbase.h>
#include <condition_variable>
#include <deque>
#include <optional>
#include <shlwapi.h>
#include <algorithm>
#include <chrono>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cwctype>
#include <filesystem>
#include <fstream>
#include <limits>
#include <sstream>
#include <unordered_set>
#include <utility>
#if __has_include("texline_trial.inc")
#include <bcrypt.h>
#include <shlobj.h>
#include <map>
#include "texline_trial.inc"
#define TEXLINE_ENGINE_TRIAL 1
#endif

namespace fs = std::filesystem;

namespace texline {

bool trialEngineAvailable() {
#ifdef TEXLINE_ENGINE_TRIAL
    return true;
#else
    return false;
#endif
}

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

// Check the original spelling before canonicalization can hide a redirect.
static bool approvedRoot(const fs::path& base, const fs::path& candidate) {
    auto resolve = [](const fs::path& input) -> std::wstring {
        if (!input.is_absolute() || input.native().find(L'\0') != std::wstring::npos ||
            input.relative_path().native().find(L':') != std::wstring::npos) return {};
        auto part = input.root_path();
        for (const auto& segment : input.relative_path()) {
            part /= segment;
            if (isRedirectingReparsePointW(part.wstring())) return {};
        }
        HANDLE h = CreateFileW(input.c_str(),0,FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                               nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);
        if (h == INVALID_HANDLE_VALUE) return {};
        std::wstring path(32768,0);
        DWORD n = GetFinalPathNameByHandleW(h,path.data(),DWORD(path.size()),FILE_NAME_NORMALIZED);
        CloseHandle(h);
        if (!n || n >= path.size()) return {};
        path.resize(n);
        return path;
    };
    auto root = resolve(base);
    if (root.empty()) return false;
    if (root.back() != L'\\') root += L'\\';
    auto file = resolve(candidate);
    return file.size() > root.size() && file.starts_with(root);
}

void detectRootAndEngine(const std::wstring& activeFile, const std::string& requestedEngine,
                         std::wstring& outRootFile, std::string& outEngine,
                         const std::wstring& approvedWorkspaceDir) {
    outRootFile = activeFile;
    if (!approvedWorkspaceDir.empty() && !approvedRoot(approvedWorkspaceDir, activeFile)) {
        outRootFile.clear();
        return;
    }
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
                auto requested = fs::path(activeFile).parent_path() / utf8ToWide(rel);
                if (!approvedWorkspaceDir.empty() && !rel.empty() && !approvedRoot(approvedWorkspaceDir, requested)) {
                    outRootFile.clear();
                    return;
                }
                fs::path cand = fs::weakly_canonical(requested, ec);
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
    if (rh.find("luacode") != std::string::npos || rh.find("luatexja") != std::string::npos ||
        rh.find("directlua") != std::string::npos || rh.find("lualatex") != std::string::npos) {
        outEngine = "lualatex"; return;
    }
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
    bool found = false;
    for (auto suffix : {L".synctex.gz", L".synctex"}) {
        uint64_t time, size;
        if (statRegularFileW((dir / (stem + suffix)).wstring(), time, size) && (!found || time > outMtime)) {
            outMtime = time;
            outSize = size;
            found = true;
        }
    }
    return found;
}

static bool resolveEffectiveSynctexPdfW(const fs::path& requestedPdf, const std::wstring& fallbackDocDir,
                                        const std::wstring& userDataDir, fs::path& outPdf,
                                        uint64_t& outMtime, uint64_t& outSize) {
    bool found = false;
    auto consider = [&](const fs::path& pdf) {
        uint64_t time, size;
        if (resolveSynctexStampW(pdf, time, size) && (!found || time > outMtime)) {
            outPdf = pdf;
            outMtime = time;
            outSize = size;
            found = true;
        }
    };
    consider(requestedPdf);
    std::wstring stem = requestedPdf.stem().wstring();
    if (stem.empty()) return false;
    std::vector<fs::path> searchDirs;
    fs::path pdfDir = requestedPdf.parent_path();
    if (!pdfDir.empty()) searchDirs.push_back(pdfDir);
    if (!fallbackDocDir.empty()) {
        fs::path fbDir(fallbackDocDir);
        if (toLowerWide(fbDir.wstring()) != toLowerWide(pdfDir.wstring())) searchDirs.push_back(fbDir);
    }
    for (const auto& baseDir : searchDirs) {
        fs::path localCachePdf = baseDir / L".texline-cache" / (stem + L".pdf");
        consider(localCachePdf);
        if (!userDataDir.empty()) {
            fs::path isoDir(resolveBuildCacheDirW(baseDir.wstring(), userDataDir, true));
            consider(isoDir / (stem + L".pdf"));
        }
    }
    return found;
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

Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath, const std::wstring& userDataDir) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || texPath.empty() || pdfPath.empty()) { res["error"] = "synctex binary or paths unavailable"; return res; }
    fs::path reqPdf(pdfPath), pdfP;
    std::wstring texDir = fs::path(texPath).parent_path().wstring();
    uint64_t syncMtime = 0, syncSize = 0;
    if (!resolveEffectiveSynctexPdfW(reqPdf, texDir, userDataDir, pdfP, syncMtime, syncSize)) { res["error"] = "no synctex match"; return res; }

    const int normLine = std::max(1, line), normCol = std::max(0, col);
    const std::wstring pdfKey = toLowerWide(pdfP.wstring());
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

Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y, const std::wstring& fallbackDocDir, const std::wstring& userDataDir) {
    Json res = Json::object(); res["ok"] = false;
    if (tc.synctex.empty() || pdfPath.empty() || page < 1) { res["error"] = "synctex binary or pdf unavailable"; return res; }
    fs::path reqPdf(pdfPath), pdfP;
    uint64_t syncMtime = 0, syncSize = 0;
    if (!resolveEffectiveSynctexPdfW(reqPdf, fallbackDocDir, userDataDir, pdfP, syncMtime, syncSize)) { res["error"] = "no inverse synctex match"; return res; }

    const int x100 = (int)std::llround(x * 100.0), y100 = (int)std::llround(y * 100.0);
    const std::wstring pdfKey = toLowerWide(pdfP.wstring());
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
    // IO_REPARSE_TAG_CLOUD and CLOUD_1 ... CLOUD_F differ only in bits 12..15.
    // RECALL_ON_DATA_ACCESS alone never authorizes an unknown reparse tag.
    if ((tag & 0xFFFF0FFFU) == 0x9000001AU) return false;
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
    for (;;) {
        if (!ReadFile(h, tail, sizeof(tail), &extra, nullptr)) { CloseHandle(h); return false; }
        if (!extra) break;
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
    for (;;) {
        if (!ReadFile(hSrc, buf, sizeof(buf), &rd, nullptr)) { copied = false; lastErr = GetLastError(); break; }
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

// A sync client may preserve size and mtime across an edit. Never use either
// as an identity for a bibliography. Files outside the project, redirected
// files and inputs exceeding the scan budget are left to the stock backend.
static bool hashBibInput(uint64_t& h, const fs::path& base, const std::string& name, size_t& remaining) {
    if (name.empty() || name.find_first_of(":\\") != std::string::npos ||
        name.find('\0') != std::string::npos || name.front() == '/') return false;
    const auto rel = fs::path(utf8ToWide(name));
    if (rel.empty() || rel.has_root_path()) return false;
    for (const auto& part : rel) if (part == L"..") return false;
    auto file = base / rel;
    if (toLowerWide(file.extension().wstring()) != L".bib") file += L".bib";
    std::string bytes;
    if (!approvedRoot(base, file) || !readFileBytesFastW(file.wstring(), bytes, remaining, true)) return false;
    remaining -= bytes.size();
    const auto digest = sha256Hex(bytes);
    if (digest.empty()) return false;
    h = fnv1aUpdate(h, digest.data(), digest.size());
    return true;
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

// \include writes <chapter>.aux under -output-directory. Neither TeX Live
// nor the kernel creates intermediate directories. Prepare both cache modes
// from literal, existing chapter paths, never by copying the project tree.
static void prepareChapterDirs(const fs::path& snapshot, const fs::path& work, const fs::path& cache) {
    const auto src = readTextFileLimited(snapshot, 16 * 1024 * 1024, true);
    if (src.find("\\include") == std::string::npos && src.find("\\subinclude") == std::string::npos &&
        src.find("\\subfileinclude") == std::string::npos) return;
    std::unordered_set<std::wstring> visited;
    size_t count = 0;
    auto skipSpace = [&](size_t& pos) {
        while (pos < src.size()) {
            if (src[pos] == '%') pos = src.find_first_of("\r\n", pos);
            else if (src[pos] == ' ' || src[pos] == '\r' || src[pos] == '\n' || src[pos] == '\t') ++pos;
            else break;
        }
    };
    auto group = [&](size_t& pos) -> std::string_view {
        skipSpace(pos);
        if (pos >= src.size() || src[pos] != '{') return {};
        const auto start = ++pos;
        const auto end = src.find_first_of("}\\{%\r\n#$^~", start);
        if (end == src.npos || src[end] != '}' || end - start > 260) return {};
        pos = end + 1;
        return std::string_view(src).substr(start, end - start);
    };
    size_t pos = 0;
    while (pos < src.size() && count < 1024) {
        pos = src.find_first_of("\\%", pos);
        if (pos == src.npos) break;
        if (src[pos] == '%') { skipSpace(pos); continue; }
        if (++pos >= src.size()) break;
        const size_t start = pos;
        while (pos < src.size() && std::isalpha(static_cast<unsigned char>(src[pos]))) ++pos;
        if (pos == start) { ++pos; continue; }
        const auto cmd = std::string_view(src).substr(start, pos - start);
        if (cmd == "begin") {
            auto env = group(pos);
            if (env == "verbatim" || env == "verbatim*" || env == "Verbatim" || env == "lstlisting" ||
                env == "minted" || env == "comment" || env == "filecontents" || env == "filecontents*") {
                const auto close = "\\end{" + std::string(env) + "}";
                const auto end = src.find(close, pos);
                if (end == src.npos) break;
                pos = end + close.size();
            }
            continue;
        }
        if (cmd == "verb" && pos < src.size()) {
            if (src[pos] == '*') ++pos;
            if (pos < src.size()) {
                const auto end = src.find(src[pos], pos + 1);
                pos = end == src.npos ? src.size() : end + 1;
            }
            continue;
        }
        std::string path;
        if (cmd == "includefrom" || cmd == "subincludefrom") {
            skipSpace(pos);
            if (pos < src.size() && src[pos] == '*') ++pos;
            path = group(pos);
            if (path.empty()) continue;
            if (path.back() != '/') path += '/';
        } else if (cmd != "include" && cmd != "subfileinclude") continue;
        auto part = group(pos);
        if (part.empty()) continue;
        path += part;
        fs::path rel;
        if (!isSafeRelativeAuxSubpath(path, rel)) continue;
        const auto sub = rel.parent_path();
        if (sub.empty() || visited.contains(sub.native())) continue;
        ++count;
        auto source = work / rel;
        if (toLowerWide(source.extension().wstring()) != L".tex") source += L".tex";
        if (!approvedRoot(work, source)) continue;
        visited.insert(sub.native());
        auto dir = cache;
        std::error_code ec;
        for (const auto& part : sub) {
            if (part.empty() || part.native().back() == L'.' || part.native().back() == L' ') break;
            dir /= part;
            if (isRedirectingReparsePointW(dir.wstring())) break;
            fs::create_directory(dir, ec);
            if (ec || isRedirectingReparsePointW(dir.wstring())) break;
        }
    }
}

// The real compiler must read the original filename for SyncTeX, \jobname
// and relative inputs. A second pass can otherwise pick up a newer revision
// than the staged source and publish an unrelated PDF under that snapshot.
static bool matchesBuildInput(const fs::path& root, const fs::path& snapshot,
                              uint64_t expectedTime, uint64_t expectedSize) {
    uint64_t stamp = 0, bytes = 0;
    if (!statRegularFileW(root.wstring(), stamp, bytes) ||
        stamp != expectedTime || bytes != expectedSize || isRedirectingReparsePointW(snapshot.wstring())) return false;
    std::ifstream a(root, std::ios::binary), b(snapshot, std::ios::binary);
    if (!a || !b) return false;
    char current[16384], staged[sizeof(current)];
    while (bytes > 0) {
        const auto n = static_cast<std::streamsize>((std::min)(bytes, uint64_t(sizeof(current))));
        if (!a.read(current, n) || !b.read(staged, n) || std::memcmp(current, staged, size_t(n))) return false;
        bytes -= uint64_t(n);
    }
    return a.peek() == EOF && b.peek() == EOF && !a.bad() && !b.bad() &&
           statRegularFileW(root.wstring(), stamp, bytes) && stamp == expectedTime && bytes == expectedSize;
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

// Cache evidence is local to this project. Never accept a stale token for
// a truncated/replaced bibliography, even if all citation keys still match.
static std::string bibReceipt(const BibNeedInfo& info, const fs::path& cache, const std::wstring& stem) {
    if (info.kind != BibKind::Bibtex || info.sig.empty()) return info.sig;
    std::string bbl;
    if (!readFileBytesFastW((cache/(stem+L".bbl")).wstring(),bbl,16*1024*1024,true) || bbl.empty()) return {};
    auto hash = sha256Hex(bbl);
    return hash.empty() ? std::string{} : "bib2:" + info.sig + ":" + hash;
}

static BibNeedInfo inspectBibNeed(const fs::path& workDir, const fs::path& cacheDir, const std::wstring& stem,
                                  const std::string& passLog, uint64_t minBcfFileTime, const fs::path& bibTool) {
    BibNeedInfo info;
    size_t remaining = 16 * 1024 * 1024;
    bool reusable = true;
    uint64_t bblMt = 0, bblSz = 0;
    info.bblExists = statRegularFileW((cacheDir / (stem + L".bbl")).wstring(), bblMt, bblSz, false) && bblSz > 0;

    fs::path bcfPath = cacheDir / (stem + L".bcf");
    uint64_t bcfMt = 0, bcfSz = 0;
    if (statRegularFileW(bcfPath.wstring(), bcfMt, bcfSz, false) && bcfSz > 0) {
        bool freshBcf = (bcfMt >= minBcfFileTime) || passLog.find("biblatex") != std::string::npos || passLog.find("Biber") != std::string::npos;
        if (freshBcf) {
            std::string bcf = readTextFileLimited(bcfPath, 16 * 1024 * 1024);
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
                        reusable = reusable && hashBibInput(h, workDir, rawStr, remaining);
                    }
                    pos = close + kCloseTag.size();
                }
                if (reusable) info.sig = fnv1aHex(h);
                return info;
            }
        }
    }

    fs::path auxPath = cacheDir / (stem + L".aux");
    std::string auxTxt = readTextFileLimited(auxPath, 16 * 1024 * 1024);
    if (!auxTxt.empty()) {
        size_t auxBudget = 16*1024*1024, inputs = 0;
        bool hasBibData = false, hasCitationOrStyle = false;
        uint64_t h = 14695981039346656037ULL;
        h = fnv1aUpdate(h, "bibtex:", 7);
        std::vector<std::string> bibNames;
        auto scanBib = [&](auto&& self, const std::string& txt, unsigned depth) -> void {
            size_t pos = 0, total = txt.size();
            while (pos < total) {
                size_t nl = txt.find('\n', pos);
                size_t end = (nl == std::string::npos) ? total : nl;
                std::string_view t = trimSv(std::string_view(txt.data() + pos, end - pos));
                pos = (nl == std::string::npos) ? total : (nl + 1);
                if (t.starts_with("\\@input{")) {
                    fs::path rel;
                    std::string child;
                    auto end = t.find('}',8);
                    if (depth >= 32 || ++inputs > 1024 || end == t.npos ||
                        !isSafeRelativeAuxSubpath(t.substr(8,end-8),rel) || toLowerWide(rel.extension().wstring())!=L".aux" ||
                        !approvedRoot(cacheDir,cacheDir/rel) ||
                        !readFileBytesFastW((cacheDir/rel).wstring(),child,auxBudget,true)) {
                        reusable=false;
                        continue;
                    }
                    auxBudget-=child.size();
                    self(self,child,depth+1);
                } else if (t.rfind("\\bibdata{", 0) == 0) {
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
                    if (t.starts_with("\\bibstyle{")) {
                        fs::path style;
                        auto end=t.find('}',10);
                        if (end==t.npos || !isSafeRelativeAuxSubpath(t.substr(10,end-10),style)) {
                            reusable=false;
                            continue;
                        }
                        if (toLowerWide(style.extension().wstring())!=L".bst") style+=L".bst";
                        auto base=workDir;
                        if (GetFileAttributesW((base/style).c_str())==INVALID_FILE_ATTRIBUTES) {
                            if (GetLastError()!=ERROR_FILE_NOT_FOUND || style.has_parent_path() ||
                                GetEnvironmentVariableW(L"BSTINPUTS",nullptr,0)) { reusable=false; continue; }
                            base=bibTool.parent_path().parent_path().parent_path()/L"texmf-dist/bibtex/bst";
                            base/=style.stem().wstring().ends_with(L"nat") ? L"natbib" : L"base";
                        }
                        std::string bytes;
                        if (!approvedRoot(base,base/style) || !readFileBytesFastW((base/style).wstring(),bytes,remaining,true)) {
                            reusable=false;
                            continue;
                        }
                        remaining-=bytes.size();
                        h=fnv1aUpdate(h,bytes.data(),bytes.size());
                    }
                }
            }
        };
        // unsrt and similar styles depend on first appearance, including
        // citations before, between and after chapter includes.
        scanBib(scanBib,auxTxt,0);
        std::string().swap(auxTxt);
        if (hasBibData && hasCitationOrStyle) {
            std::string binary;
            if (!readFileBytesFastW(bibTool.wstring(),binary,4*1024*1024,true)) reusable=false;
            else h=fnv1aUpdate(h,binary.data(),binary.size());
            for (const auto& nm : bibNames) {
                reusable = reusable && hashBibInput(h, workDir, nm, remaining);
            }
            info.kind = BibKind::Bibtex;
            if (reusable) info.sig = fnv1aHex(h);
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

// A stale Windows/Fonts entry in a read-only TeX Live cache otherwise
// forces a full scan every time. Preserve fonts.conf, search paths and
// fontconfig's own invalidation. Seed once to avoid rescanning TeX Live too.
static fs::path texLiveRoot(const fs::path& exe) {
    std::error_code ec;
    const auto root = exe.parent_path().parent_path().parent_path();
    if (!root.is_absolute() || !fs::is_regular_file(root / L"texmf-dist/web2c/texmf.cnf", ec)) return {};
    return root;
}

static std::wstring fontCacheFor(const fs::path& exe, const fs::path& profile) {
    if (profile.empty() || GetEnvironmentVariableW(L"FC_CACHEDIR", nullptr, 0) ||
        GetEnvironmentVariableW(L"FONTCONFIG_FILE", nullptr, 0) ||
        GetEnvironmentVariableW(L"FONTCONFIG_PATH", nullptr, 0)) return {};
    const auto root = texLiveRoot(exe);
    if (root.empty()) return {};
    const auto src = root / L"texmf-var/fonts/cache";
    const auto parent = profile / L"fontconfig";
    const auto dir = parent / workDirHashHexW(root.wstring());
    std::error_code ec;
    if (!fs::is_directory(src, ec) || isRedirectingReparsePointW(parent.wstring()) ||
        isRedirectingReparsePointW(dir.wstring())) return {};
    static std::mutex seedLock;
    std::lock_guard guard(seedLock);
    if (!fs::is_directory(dir, ec)) {
        fs::create_directories(parent, ec);
        if (ec) return {};
        auto tmp = dir;
        tmp += L".seed-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(GetTickCount64());
        if (!fs::create_directory(tmp, ec)) return {};
        for (fs::directory_iterator it(src, ec), end; !ec && it != end; it.increment(ec)) {
            const auto& path = it->path();
            if (path.filename().wstring().find(L".cache-") == std::wstring::npos ||
                isRedirectingReparsePointW(path.wstring()) || !it->is_regular_file(ec)) continue;
            CopyFileW(path.c_str(), (tmp / path.filename()).c_str(), TRUE);
        }
        if (!MoveFileW(tmp.c_str(), dir.c_str())) {
            fs::remove_all(tmp, ec);
            if (!fs::is_directory(dir, ec)) return {};
        }
    }
    return dir.generic_wstring();
}

static std::vector<wchar_t> buildEnvBlockPrepend(const std::vector<std::pair<std::wstring, std::wstring>>& prepends,
                                                 bool preview = false, const std::wstring& fontCache = {}, bool compact = false, bool disposableDocument = false) {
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
    // Only the disposable TeX Live workers use smaller Web2C tables. Never
    // change a user's environment or the limits on the normal fallback run.
    if (compact) {
        for (const auto& [k,v] : std::initializer_list<std::pair<std::wstring,std::wstring>>{
                {L"font_mem_size",disposableDocument ? L"1000000" : L"1600000"}, {L"pool_size",L"1800000"},
                {L"hash_extra",L"100000"}, {L"max_strings",L"180000"}}) {
            auto u = toUp(k);
            if (std::none_of(entries.begin(), entries.end(), [&](const Entry& e) { return e.upper == u; }))
                entries.push_back({k,u,v});
        }
    }
    if (!fontCache.empty()) entries.push_back({L"FC_CACHEDIR", L"FC_CACHEDIR", fontCache});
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
    if (preview) {
        std::erase_if(entries, [](const Entry& e) { return e.upper == L"OPENOUT_ANY"; });
        entries.push_back({L"openout_any", L"OPENOUT_ANY", L"p"});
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

std::vector<wchar_t> texBuildEnvironment(const std::wstring& exe, const std::wstring& profile, bool restricted) {
    auto name = toLowerWide(fs::path(exe).filename().wstring());
    auto fonts = name == L"xelatex.exe" || name == L"latexmk.exe" ? fontCacheFor(exe, profile) : std::wstring{};
    if (!restricted && fonts.empty()) return {};
    return buildEnvBlockPrepend({}, restricted, fonts);
}

struct UniquePipe {
    HANDLE value = nullptr;
    UniquePipe() = default;
    UniquePipe(const UniquePipe&) = delete;
    UniquePipe& operator=(const UniquePipe&) = delete;
    void close() { if (value) CloseHandle(value); value = nullptr; }
    HANDLE release() { HANDLE h = value; value = nullptr; return h; }
    ~UniquePipe() { close(); }
};

// All processes (including format builders and xdvipdfmx) belong to a private job.
// The parent owns only the write end of stdin and the read end of merged stdout/stderr.
struct EnginePipes {
    UniquePipe job, process, input, output;
    bool start(const std::wstring& exe, const fs::path& dir, std::wstring command, std::vector<wchar_t>& env,
               SIZE_T standbyLimit = 0) {
        SECURITY_ATTRIBUTES sec{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        UniquePipe reader, writer;
        if (!CreatePipe(&reader.value, &input.value, &sec, 0) ||
            !SetHandleInformation(input.value, HANDLE_FLAG_INHERIT, 0) ||
            !CreatePipe(&output.value, &writer.value, &sec, 256 * 1024) ||
            !SetHandleInformation(output.value, HANDLE_FLAG_INHERIT, 0)) return false;
        job.value = CreateJobObjectW(nullptr, nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (standbyLimit) {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
            limits.JobMemoryLimit = standbyLimit;
        }
        if (!job.value || !SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return false;

        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
        std::vector<unsigned char> attributes(bytes);
        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        si.StartupInfo.wShowWindow = SW_HIDE;
        si.StartupInfo.hStdInput = reader.value;
        si.StartupInfo.hStdOutput = si.StartupInfo.hStdError = writer.value;
        si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributes.data());
        HANDLE inherited[] = {reader.value, writer.value};
        PROCESS_INFORMATION pi{};
        if (!InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes)) return false;
        bool created = UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                inherited, sizeof(inherited), nullptr, nullptr) &&
            CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, TRUE,
                CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                env.empty() ? nullptr : env.data(), dir.c_str(), &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(si.lpAttributeList);
        if (!created) return false;
        process.value = pi.hProcess;
        const bool started = AssignProcessToJobObject(job.value, pi.hProcess) && ResumeThread(pi.hThread) != DWORD(-1);
        CloseHandle(pi.hThread);
        if (!started) { TerminateProcess(pi.hProcess, 1); WaitForSingleObject(pi.hProcess, 1000); }
        else SetPriorityClass(process.value, BELOW_NORMAL_PRIORITY_CLASS);
        return started;
    }

};

// Stock Web2C waits at ** for a file name. No document is opened, no
// preamble executed, and no auxiliary file held until the normal build
// lease, save and snapshot have all succeeded. Never reuse a TeX state.
namespace {
struct PreviewWorker;
#ifdef TEXLINE_WARM_DOCUMENT
namespace warm {
bool eligible(std::string_view src);
bool stockDirectory(const fs::path& dir);
}
#endif
}
struct TexStartup : EnginePipes {
    bool seedOnly = false;
    std::function<std::shared_ptr<PreviewWorker>()> fragment;
    std::function<bool(const fs::path&, const std::atomic<bool>&, std::string&)> document;
    int checkpointLine = 0;
    std::function<bool()> ready;
    fs::path root, cache;
    std::wstring exe;
    static bool eligible(const fs::path& root, const fs::path& exe) {
        const auto engine = toLowerWide(exe.filename().wstring());
        if ((engine != L"xelatex.exe" && engine != L"pdflatex.exe") || texLiveRoot(exe).empty()) return false;
        // Keep Web2C first-line format handling and unusual command-line names on the original path.
        const auto name = root.filename().wstring();
        if (name.empty() || name.front() == L'-' || name.front() == L' ' || name.size() > 240) return false;
        for (wchar_t ch : name) {
            if ((ch >= L'a' && ch <= L'z') || (ch >= L'A' && ch <= L'Z') ||
                (ch >= L'0' && ch <= L'9') || ch == L' ' || ch == L'.' || ch == L'_' || ch == L'-') continue;
            if (engine != L"xelatex.exe" || ch < 0x4e00 || ch > 0x9fff) return false;
        }
        const auto head = readHeadUtf8(root.wstring(), 512);
        return !head.empty() && head.find("%&") == std::string::npos;
    }
    static std::shared_ptr<TexStartup> prepare(const fs::path& root, const fs::path& cache,
                                               const std::wstring& exe, const fs::path& profile) {
        if (!eligible(root, exe)) return {};
        auto p = std::make_shared<TexStartup>();
        p->root = root; p->cache = cache; p->exe = exe;
        auto env = texBuildEnvironment(exe, profile.wstring());
        auto cmd = quoteArg(exe) + L" -synctex=1 -interaction=nonstopmode -file-line-error -output-directory=" +
                   quoteArg(cache.generic_wstring());
        if (!p->start(exe, root.parent_path(), cmd, env)) return {};
        return p;
    }
    bool feed(const fs::path& file, const fs::path& dir, const std::wstring& engine) {
        if (root != file || cache != dir || exe != engine || !eligible(file, engine) ||
            WaitForSingleObject(process.value, 0) != WAIT_TIMEOUT) return false;
        const auto line = "\"" + wideToUtf8(root.filename().wstring()) + "\"\n";
        SetPriorityClass(process.value, NORMAL_PRIORITY_CLASS);
        DWORD n = 0;
        bool ok = WriteFile(input.value, line.data(), DWORD(line.size()), &n, nullptr) && n == line.size();
        input.close();
        return ok;
    }
};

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
    CloseHandle(pi.hThread);
    return collectStep(hJob, hRead, pi.hProcess, outLog, outExitCode, onLogChunk, onLogLine);
}

bool CompileManager::collectStep(HANDLE hJob, HANDLE hRead, HANDLE process, std::string& outLog, DWORD& outExitCode,
                                 const std::function<void(const std::string&)>& onLogChunk,
                                 const std::function<void(std::string_view)>& onLogLine) {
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
    WaitForSingleObject(process, INFINITE);
    GetExitCodeProcess(process, &outExitCode);
    CloseHandle(hRead); CloseHandle(process);
    { std::lock_guard<std::mutex> lk(m_mutex); if (m_activeJob == hJob) m_activeJob = nullptr; }
    if (hJob) CloseHandle(hJob);
    return !m_cancelRequested.load();
}

static uint64_t nowFileTime100ns() {
    FILETIME ft{};
    GetSystemTimeAsFileTime(&ft);
    return (uint64_t(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
}

namespace {
std::mutex buildMutex;
std::vector<const BuildLease*> builds;
}
BuildLease::BuildLease(const std::wstring& directory, const std::wstring& stem) : output(stem) {
    std::error_code ec;
    auto path = fs::weakly_canonical(directory, ec);
    if (ec || path.empty()) return;
    if (!path.has_filename()) path = path.parent_path();
    dir = path.make_preferred().wstring();
    std::lock_guard guard(buildMutex);
    for (auto* active : builds) {
        if (CompareStringOrdinal(dir.c_str(),-1,active->dir.c_str(),-1,TRUE) == CSTR_EQUAL &&
            (output.empty() || active->output.empty() ||
             CompareStringOrdinal(output.c_str(),-1,active->output.c_str(),-1,TRUE) == CSTR_EQUAL)) return;
    }
    builds.push_back(this);
    held = true;
}
BuildLease::~BuildLease() {
    if (!held) return;
    std::lock_guard guard(buildMutex);
    std::erase(builds, this);
}

#ifdef TEXLINE_ENGINE_TRIAL
// One trusted sidecar directory per editor build. Resolve the actual format
// before pinning it, including when a second xelatex.fmt exists in the profile.
template<class CheckFormat>
static bool tryTrialEngine(trial::Dependencies& locks, bool pdf, const fs::path& work, const fs::path& cache,
                           std::vector<wchar_t>& environment, std::wstring& compiler, CheckFormat check) {
    wchar_t image[MAX_PATH], sys[MAX_PATH];
    DWORD n = GetModuleFileNameW(nullptr, image, MAX_PATH);
    UINT m = GetSystemDirectoryW(sys, MAX_PATH);
    if (!n || n>=MAX_PATH || !m || m>=MAX_PATH) return false;
    const auto app = fs::path(image).parent_path();
    const auto dir = app / L"engine";
    const auto core = dir / (pdf ? L"texline-pdftex.exe" : L"texline-core.exe");
    const auto fmt = trial::tl + (pdf ? L"\\texmf-var\\web2c\\pdftex\\pdflatex.fmt" : L"\\texmf-var\\web2c\\xetex\\xelatex.fmt");
    const auto name = pdf ? L"pdflatex.fmt" : L"xelatex.fmt";
#ifndef TEXLINE_INLINE_FMT
    const auto kpse = trial::bin + L"\\kpsewhich.exe";
#else
    (void)check;
#endif
    bool shadow = false;
    if (!trial::directory(app.wstring()) || !trial::directory(dir.wstring()) ||
        !trial::absent((work / name).wstring()) || !trial::absent((cache / name).wstring()) ||
        !trial::stockLayout(false,shadow) || !locks.load(pdf)) return false;
    if (pdf) {
#ifdef TEXLINE_PDF_TRIAL
        if (!locks.match(core.wstring(),trial::pdfHash,trial::pdfSize) ||
            !locks.match(trial::bin+L"\\pdflatex.exe","4b582d0be712b74ae5090aba2d7338f185082f6446cbee7b26115e8ab6e21184") ||
            !locks.match(trial::bin+L"\\pdftex.dll","3e0659cc6235a372413844d98f8ee6f8e9aa875147d9229700017fe5a5bb0fc6") ||
            !locks.match(fmt,"d4b28f317503ca26d3ac8265f71eb374b2f3c67f58604123e1de19b1ad6b2b38")) return false;
#else
        return false;
#endif
    } else if (!locks.match(core.wstring(),trial::experimental,trial::coreSize) ||
#ifdef TEXLINE_TRIAL_DRIVER
        app.wstring().find_first_of(L"\"&|<>^%!()") != std::wstring::npos ||
        cache.wstring().find_first_of(L"\"&|<>^%!()") != std::wstring::npos ||
        !locks.match((dir / L"xdvipdfmx.exe").wstring(),trial::driverHash,1157632) ||
#endif
        !locks.match((dir / L"icudt72.dll").wstring(), "71680bd8cc86127a5064b67a4c55da354137ba26568f42ffd0447b4e10bd48a9") ||
#ifndef TEXLINE_INLINE_FMT
        !locks.match(kpse,"e3df853c260497774c0a6a4ac54ba9561ac0361512126ee6bf050db1eb783583") ||
#endif
        !locks.match(fmt,trial::format)) return false;
    // Retain editor font cache and TeX data paths. Constrain command lookup
    // only in the private child environment and only after qualification.
    std::map<std::wstring,std::wstring> env;
    auto base = environment.empty() ? buildEnvBlockPrepend({}) : environment;
    for (auto p=base.data(); *p; p+=wcslen(p)+1) {
        std::wstring pair(p);
        auto at=pair.find(L'=',1);
        if (at==std::wstring::npos) return false;
        auto name=pair.substr(0,at);
        for (auto& ch:name) ch=static_cast<wchar_t>(towupper(ch));
        env[name]=pair;
    }
    const std::wstring system(sys);
    env[L"PATH"]=L"PATH="+trial::bin+L";"+system;
    env[L"COMSPEC"]=L"COMSPEC="+system+L"\\cmd.exe";
    env[L"NODEFAULTCURRENTDIRECTORYINEXEPATH"]=L"NoDefaultCurrentDirectoryInExePath=1";
    env[L"MKTEXFMT"]=L"MKTEXFMT=0";
    auto block=[&] {
        std::vector<wchar_t> v;
        for (const auto& [_,s]:env) v.insert(v.end(),s.c_str(),s.c_str()+s.size()+1);
        v.push_back(0);
        return v;
    };
#ifndef TEXLINE_INLINE_FMT
    auto queryEnv=block();
    std::string result;
    if (!check(quoteArg(kpse)+L" -progname=xelatex -engine=xetex -format=fmt xelatex.fmt",queryEnv,result) ||
        _wcsicmp(trial::slash(utf8ToWide(trimStr(result))).c_str(),trial::slash(fmt).c_str())!=0) return false;
    env[L"TEXFORMATS"]=L"TEXFORMATS="+trial::slash(fs::path(fmt).parent_path().wstring());
#endif
    environment=block();
    compiler=core.wstring();
    return true;
}
#endif

bool CompileManager::startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine,
                                  bool writeBackToDocDir, const std::wstring& userDataDir, bool isolateLocalCache, bool includeSynctex,
                                  std::function<void(const std::string&)> onLogChunk,
                                  std::function<void(const CompileResult&)> onDone,
                                  std::function<void(const CompilePhaseEvent&)> onPhase,
                                  std::function<bool(const std::wstring&)> checkSyncDir, bool companion, const std::wstring& approvedWorkspaceDir,
                                  std::shared_ptr<TexStartup> startup) {
    if (m_running.exchange(true)) return false;
    m_cancelRequested.store(false);
    if (m_worker.joinable()) m_worker.join();

    m_worker = std::thread([this, tc, activeFile, requestedEngine, writeBackToDocDir, userDataDir, isolateLocalCache, includeSynctex,
                            onLogChunk = std::move(onLogChunk), onDone = std::move(onDone), onPhase = std::move(onPhase),
                            companion, approvedWorkspaceDir, startup = std::move(startup), checkSyncDir = std::move(checkSyncDir)]() mutable {
        auto t0 = std::chrono::steady_clock::now();
        CompileResult res;
        std::wstring rootFile; std::string engine;
        // Remote requests have already validated an explicit root and engine.
        // Do not let a magic comment redirect compilation outside that root.
        if (companion) { rootFile = activeFile; engine = requestedEngine; }
        else detectRootAndEngine(activeFile, requestedEngine, rootFile, engine, approvedWorkspaceDir);
        if (!approvedWorkspaceDir.empty() && !approvedRoot(approvedWorkspaceDir, rootFile)) {
            res.rootPath = wideToUtf8(activeFile);
            res.log = "Compilation root outside approved workspace or redirected";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        res.engine = engine; res.rootPath = wideToUtf8(rootFile);
        std::wstring exe = (engine == "xelatex") ? tc.xelatex : (engine == "lualatex") ? tc.lualatex : (engine == "latexmk") ? tc.latexmk : tc.pdflatex;
        if (exe.empty()) {
            if (companion) {
                if (onPhase) onPhase({"pass1", "tex1", engine, engine, 1});
                res.exitCode = 127; res.passes = 0;
                res.cacheDir = wideToUtf8((fs::path(rootFile).parent_path() / L".texline-cache").wstring());
            }
            res.log = "TeX compiler executable not found for engine: " + engine + "\n";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        fs::path rootP(rootFile), workDir = rootP.parent_path();
        bool effectiveIsolate = isolateLocalCache || (checkSyncDir && checkSyncDir(workDir.wstring()));
        fs::path cacheDir(resolveBuildCacheDirW(workDir.wstring(), userDataDir, effectiveIsolate));
        std::wstring stem = rootP.stem().wstring();
        BuildLease build(cacheDir.wstring(), stem);
        BuildLease publish(workDir.wstring(), stem);
        if (!build || !publish) {
            res.log = "Build or cache cleanup in progress";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        std::error_code ec;
        if (isRedirectingReparsePointW(cacheDir.wstring()) || (!cacheDir.parent_path().empty() && isRedirectingReparsePointW(cacheDir.parent_path().wstring()))) {
            res.log = "Refused symlinked build cache directory\n";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        fs::create_directories(cacheDir, ec);
        res.cacheDir = wideToUtf8(cacheDir.wstring());
        fs::path builtPdf = cacheDir / (stem + L".pdf"), builtSync = cacheDir / (stem + L".synctex.gz");
        fs::path targetPdf = workDir / (stem + L".pdf"), targetSync = workDir / (stem + L".synctex.gz");
        res.syncPdfPath = wideToUtf8(targetPdf.wstring());
        std::wstring cacheArg = cacheDir.wstring();
        std::replace(cacheArg.begin(), cacheArg.end(), L'\\', L'/');
        std::wstring texCmd = quoteArg(exe) + (engine == "latexmk" ? (companion ? L" -norc -pdf" : L" -pdf") : L"") +
            (companion ? L" -no-shell-escape" : L"") +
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

        // Stage before launching TeX. Never reconstruct a build from a later disk edit.
        static std::atomic<uint64_t> snapshotSeq{0};
        const auto snapshot = cacheDir / (stem + L".input-" + std::to_wstring(GetCurrentProcessId()) +
                                          L"-" + std::to_wstring(++snapshotSeq) + L".tmp");
        const auto builtSrc = cacheDir / (stem + L".built-source.tex");
        uint64_t sourceTime = 0, sourceSize = 0;
        if (!statRegularFileW(rootFile, sourceTime, sourceSize) ||
            !copyFileAtomicWithRetry(rootFile, snapshot.wstring(), &res.log)) {
            if (res.log.empty()) res.log = "TEXLINE_INPUT_UNAVAILABLE";
            res.diagnostics.push_back({res.rootPath, 0, "error", res.log});
            m_running.store(false); if (onDone) onDone(res); return;
        }
        struct SnapshotCleanup {
            fs::path path;
            ~SnapshotCleanup() { DeleteFileW(path.c_str()); }
        } cleanup{snapshot};
        prepareChapterDirs(snapshot, workDir, cacheDir);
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
        // The first clean pass seeds auxiliary data for slides and stock
        // CJK manuscripts. Skip only the throwaway conversion; always run
        // a normal pass before publishing, then converge as usual.
        bool slideIndex = false, paperIndex = false;
        const auto firstXdv = cacheDir / (stem + L".xdv");
        if (!companion && !startup && engine == "xelatex" && prevAuxSig.empty() && !hadPriorBuiltPdf &&
            !texLiveRoot(exe).empty() && GetFileAttributesW(firstXdv.c_str()) == INVALID_FILE_ATTRIBUTES &&
            GetLastError() == ERROR_FILE_NOT_FOUND) {
            const auto src = readTextFileLimited(snapshot, 4 * 1024 * 1024, true);
            const auto cls = src.find("\\documentclass");
            const auto doc = src.find("\\begin{document}");
            const size_t lineStart = src.rfind('\n', cls) + 1;
            if (cls != src.npos && doc != src.npos && cls < doc &&
                trimSv(std::string_view(src).substr(lineStart, cls - lineStart)).empty()) {
                const auto brace = src.find('{', cls);
                slideIndex = brace < doc && (src.compare(brace, 12, "{ctexbeamer}") == 0 ||
                                              src.compare(brace, 8, "{beamer}") == 0);
#ifdef TEXLINE_WARM_DOCUMENT
                paperIndex = !slideIndex && brace < doc && src.compare(brace, 5, "{ctex") == 0 &&
                    src.find("\\nofiles") == src.npos && warm::eligible(src) &&
                    warm::stockDirectory(workDir) && warm::stockDirectory(cacheDir);
#endif
            }
        }
        auto environment = texBuildEnvironment(exe, userDataDir, companion);
        std::wstring actualCompiler = exe;
#ifdef TEXLINE_ENGINE_TRIAL
        // Keep the locks alive through every pass. Never reinterpret project
        // settings, magic comments, companion requests or a PATH entry as an
        // instruction to load a different experimental binary.
        trial::Dependencies verified;
#ifdef TEXLINE_INLINE_FMT
        std::vector<wchar_t> originalEnv;
#endif
        // Consume an already prepared, compatible document through runTex's
        // existing snapshot/dependency checks. Do not discard the ready body
        // or start another resolver next to that worker.
        const bool warmBody = tc.trialXeTeX && startup && startup->document && !startup->seedOnly &&
            startup->root == rootP && startup->cache == cacheDir && startup->exe == exe &&
            startup->ready && startup->ready();
#ifdef TEXLINE_PDF_TRIAL
        const bool pdfTrial = engine == "pdflatex";
#else
        constexpr bool pdfTrial = false;
#endif
        if (tc.trialXeTeX && !warmBody && !companion && (engine == "xelatex" || pdfTrial)) {
            const auto checking = std::chrono::steady_clock::now();
#ifdef TEXLINE_INLINE_FMT
            originalEnv = environment;
#endif
            res.trialBackend = "fallback";
            const auto expected = pdfTrial ? trial::bin+L"\\pdflatex.exe" : trial::official;
            if (!m_cancelRequested.load() && _wcsicmp(exe.c_str(), expected.c_str()) == 0 &&
                TexStartup::eligible(rootP,exe) && trial::supportedEnvironment() &&
                tryTrialEngine(verified, pdfTrial, workDir, cacheDir, environment, actualCompiler,
                    [&](const auto& cmd,const auto& env,std::string& output) {
                        DWORD code=1;
                        return runStep(cmd,workDir.wstring(),&env,output,code,nullptr) && !code && !m_cancelRequested.load();
                    })) {
                startup.reset();
                texCmd.replace(0, quoteArg(exe).size(), quoteArg(actualCompiler));
                res.trialBackend = "experimental";
            }
            res.trialCheckMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now()-checking).count();
        }
#endif
        const auto* texEnv = environment.empty() ? nullptr : &environment;
        auto executePass = [&](const std::wstring& command, std::string& log, bool index) {
            const auto started = std::chrono::steady_clock::now();
            bool ok = runStep(command, workDir.wstring(), texEnv, log, exitCode, onLogChunk,
                              index ? nullptr : latexmkWatcher);
#ifdef TEXLINE_INLINE_FMT
            // Only the pinned first format open can report this exit status.
            // No log token can trigger a retry after document execution.
            if (ok && exitCode == (pdfTrial ? 0xE0544C04u : 0xE0544C03u) && res.trialBackend == "experimental" &&
                (pdfTrial || texPasses == 1) && !m_cancelRequested.load()) {
                const size_t prefix = quoteArg(actualCompiler).size();
                std::wstring original = quoteArg(exe) + command.substr(prefix);
                texCmd.replace(0, prefix, quoteArg(exe));
                actualCompiler = exe;
                environment = std::move(originalEnv);
                texEnv = environment.empty() ? nullptr : &environment;
                res.trialBackend = "fallback";
                log.clear();
                ok = runStep(original, workDir.wstring(), texEnv, log, exitCode, onLogChunk);
            }
#endif
            res.texProcessMs += std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now()-started).count();
            return ok;
        };
        auto runTex = [&](std::string& log) {
            auto p = std::move(startup);
            if (p && !companion && !m_cancelRequested.load() && p->document &&
                p->root == rootP && p->cache == cacheDir && p->exe == exe && p->seedOnly == prevAuxSig.empty() &&
                p->document(snapshot, m_cancelRequested, log)) {
                exitCode = 0;
                if (onLogChunk) onLogChunk(log);
                return true;
            }
            if (p && p->document) {
                if (p->seedOnly && log.starts_with("=== TeXline warm auxiliary pass")) {
                    prevAuxSig = computeAuxGroupSig(cacheDir, stem);
                    ++texPasses;
                    emitPhase({"pass2", "tex2", engine, engine, texPasses});
                }
                p.reset();
            }
            if (p && !companion && !m_cancelRequested.load() && p->feed(rootP, cacheDir, exe)) {
                {
                    std::lock_guard lock(m_mutex);
                    if (m_cancelRequested.load()) return false;
                    m_activeJob = p->job.value;
                }
                return collectStep(p->job.release(), p->output.release(), p->process.release(), log, exitCode, onLogChunk);
            }
            return executePass(texCmd, log, false);
        };
        // A first build commonly needs a second pass. Overlap only engine
        // startup, never let two passes read or write the auxiliary files together.
        auto second = actualCompiler == exe && !slideIndex && !companion && !(startup && startup->seedOnly) && prevAuxSig.empty() && (engine == "xelatex" || engine == "pdflatex")
            ? TexStartup::prepare(rootP, cacheDir, exe, userDataDir) : nullptr;
        bool indexOnly = slideIndex || paperIndex;
        bool stepOk = false;
        if (indexOnly) {
            std::wstring indexCmd = texCmd;
            indexCmd.replace(quoteArg(actualCompiler).size(), std::wstring(L" -synctex=1").size(), L" -no-pdf -synctex=0");
            stepOk = executePass(indexCmd, pass1Log, true);
            DeleteFileW(firstXdv.c_str());
            // A class or driver can require the normal PDF run even on pass 1.
            if ((!stepOk || exitCode) && !m_cancelRequested.load()) {
                indexOnly = false;
                pass1Log.clear();
                stepOk = runTex(pass1Log);
            }
        } else stepOk = runTex(pass1Log);
        startup = std::move(second);
        res.log.append(pass1Log);
        lastTexLog = std::move(pass1Log);

        if (stepOk && (!companion || !exitCode) && engine != "latexmk" && !hasFatalTexError(lastTexLog, exitCode, builtPdf)) {
            bool bibRan = false;
            const auto bibToolPath = tc.bibtex.empty() ? fs::path(exe).parent_path()/L"bibtex.exe" : fs::path(tc.bibtex);
            BibNeedInfo bib = inspectBibNeed(workDir, cacheDir, stem, lastTexLog, minBcfTime,bibToolPath);
            fs::path bibSigPath = cacheDir / (stem + L".texline-bib.sig");
            std::string savedBibSig = trimStr(readTextFileLimited(bibSigPath, 1024));
            bool explicitBibReq = (lastTexLog.find("Please (re)run Biber") != std::string::npos ||
                                   lastTexLog.find("Please (re)run BibTeX") != std::string::npos);
            if (bib.kind != BibKind::None && (!bib.bblExists || bib.sig.empty() || savedBibSig.empty() ||
                bibReceipt(bib,cacheDir,stem) != savedBibSig || explicitBibReq)) {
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
                    // Both tools can truncate the .bbl before failing. Even if
                    // the author reverts the .bib byte-for-byte afterwards,
                    // the earlier success token must never bless that .bbl.
                    DeleteFileW(bibSigPath.c_str());
                    if (bib.kind == BibKind::Biber) {
                        fs::path bcfPath = cacheDir / (stem + L".bcf");
                        uint64_t tMt = 0, tSz = 0;
                        std::wstring bcfArg = statRegularFileW(bcfPath.wstring(), tMt, tSz, false) ? bcfPath.wstring() : stem;
                        std::wstring bCmd = quoteArg(bibExe) + L" --input-directory " + quoteArg(workDir.wstring()) +
                            L" --output-directory " + quoteArg(cacheDir.wstring()) + L" " + quoteArg(bcfArg);
                        bibOk = runStep(bCmd, workDir.wstring(), nullptr, bibLog, bibExit, onLogChunk);
                    } else {
#ifdef TEXLINE_BIB_TRIAL
                        // Independently qualify the exact classic BibTeX executable.
                        // No replacement for Biber, custom tools or other engines.
                        if (pdfTrial && res.trialBackend == "experimental") {
                            res.trialBibBackend = "fallback";
                            const auto accelerated = fs::path(actualCompiler).parent_path() / L"texline-bibtex.exe";
                            if (_wcsicmp(bibExe.c_str(), (trial::bin+L"\\bibtex.exe").c_str())==0 &&
                                !GetEnvironmentVariableW(L"BIBINPUTS",nullptr,0) &&
                                !GetEnvironmentVariableW(L"BSTINPUTS",nullptr,0) &&
                                verified.match(bibExe,"bf414ae33e9b71317599fcf7aa96d5116c96454e099d0ad08eb6e37b1bd19ed9") &&
                                verified.match(accelerated.wstring(),trial::bibHash,trial::bibSize)) {
                                bibExe=accelerated.wstring();
                                res.trialBibBackend="experimental";
                            }
                        }
#endif
                        auto envBlock = buildEnvBlockPrepend({{L"BIBINPUTS", workDir.wstring()}, {L"BSTINPUTS", workDir.wstring()}});
                        std::wstring bCmd = quoteArg(bibExe) + L" " + quoteArg(stem);
                        bibOk = runStep(bCmd, cacheDir.wstring(), &envBlock, bibLog, bibExit, onLogChunk);
                    }
                    res.log.append(bibLog);
                    const bool bibWarning = !companion && bib.kind == BibKind::Bibtex && bibExit == 1;
                    if (!bibOk || (bibExit != 0 && !bibWarning)) {
                        stepOk = false;
                        exitCode = bibExit ? bibExit : 1;
                        lastTexLog = bibLog;
                        if (!m_cancelRequested.load())
                            bibErrMsg = toolTag + " exited with code " + std::to_string(exitCode) + " (check compile log)";
                    } else {
                        if (!bibExit && !bib.sig.empty()) {
                            const auto after=inspectBibNeed(workDir,cacheDir,stem,lastTexLog,minBcfTime,bibToolPath);
                            if (after.kind==bib.kind && after.sig==bib.sig)
                                writeTextFileSimple(bibSigPath, bibReceipt(bib,cacheDir,stem));
                        }
                        bibRan = true;
                    }
                }
            }

            std::string curAuxSig = computeAuxGroupSig(cacheDir, stem);
            constexpr int kMaxPasses = 4;
            bool needNext = stepOk && (indexOnly || bibRan || curAuxSig != prevAuxSig || hasExplicitRerunWarning(lastTexLog));
            while (needNext && texPasses < kMaxPasses && !m_cancelRequested.load()) {
                prevAuxSig = curAuxSig;
                ++texPasses;
                emitPhase({"pass2", "tex" + std::to_string(texPasses), engine, engine, texPasses});
                emitHeader("TeXline Smart Compile · Pass " + std::to_string(texPasses));
                std::string nextLog;
                if (!runTex(nextLog)) { stepOk = false; exitCode = 1; res.log.append(nextLog); break; }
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
        const bool publishable = stepOk && (!companion || !exitCode) && res.log.find("No pages of output.") == std::string::npos;
        if (statRegularFileW(builtPdf.wstring(), curPdfTime, curPdfSize, false)) {
            bool freshPdf = curPdfSize > 0 && (!hadPriorBuiltPdf || curPdfTime != priorPdfTime || curPdfSize != priorPdfSize);
            if (freshPdf && !res.cancelled && publishable &&
                !matchesBuildInput(rootP, snapshot, sourceTime, sourceSize)) {
                res.log += "\nTEXLINE_INPUT_CHANGED\n";
                res.cancelled = true;
            }
            if (freshPdf && (res.cancelled || !publishable || exitCode)) DeleteFileW(builtSrc.c_str());
            if (freshPdf && !res.cancelled && publishable) {
                res.localPdfPath = wideToUtf8(builtPdf.wstring());
                if (exitCode == 0) {
                    emitPhase({"sync", "sync", "synctex", engine, texPasses});
                    if (!copyFileAtomicWithRetry(snapshot.wstring(), builtSrc.wstring())) {
                        DeleteFileW(builtSrc.c_str());
                        res.log += "\nFailed to retain build source snapshot\n";
                    }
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
                        if (!companion && !isRedirectingReparsePointW(histDir.wstring()) && !isRedirectingReparsePointW(snapDir.wstring())) {
                            fs::create_directories(snapDir, ec);
                            fs::path snapTex = snapDir / (stem + L".tex");
                            copyFileAtomicWithRetry(snapshot.wstring(), snapTex.wstring());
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
        if (!bibErrMsg.empty()) res.diagnostics.push_back({res.rootPath, 1, "error", bibErrMsg});
        if (!res.cancelled && !exitCode && res.pdfPath.empty()) {
            res.diagnostics.push_back({res.rootPath, 0, "error", "Compilation produced no fresh PDF"});
        }
        res.ok = (!res.cancelled && exitCode == 0 && !res.pdfPath.empty());
        m_running.store(false);
        if (onDone) onDone(res);
    });
    return true;
}

} // namespace texline

namespace texline {
namespace {
using PreviewClock = std::chrono::steady_clock;
using TimePoint = PreviewClock::time_point;
double elapsedMs(TimePoint start) {
    return std::chrono::duration<double, std::milli>(PreviewClock::now() - start).count();
}
std::string previewToken() {
    GUID id{};
    if (FAILED(CoCreateGuid(&id))) return {};
    return sha256Hex(std::string(reinterpret_cast<const char*>(&id), sizeof(id))).substr(0, 32);
}
struct PreviewConfig {
    fs::path root, cache, previews, profile;
    std::wstring engine;
    std::string preamble, hash;
    int generation = 0, editLine = 0;
    bool slides = false, cjk = false, fmt = false, liveSlide = false, oneShot = false;
    PreviewManager::Emit emit;
};
constexpr const wchar_t* kSlideAux[] = {L".aux", L".nav", L".snm", L".toc", L".bbl"};
bool safePreviewPath(const fs::path& path);
std::string previewHash(const PreviewConfig& c) {
    // Length framing avoids ambiguity between filenames and source bytes.
    std::string bytes = "TeXline-preview-v22.1";
    auto append = [&](const std::string& s) { bytes += std::to_string(s.size()) + ":" + s; };
    append(wideToUtf8(toLowerWide(c.engine)));
    append(c.preamble);
    if (c.liveSlide) {
        append("beamer-live");
        // An externally rebuilt deck may have new numbers, citations or
        // navigation without any change in the preamble. Check file identity
        // and NTFS change times without reading megabytes on the UI thread.
        if (!safePreviewPath(c.cache)) return {};
        for (auto ext : kSlideAux) {
            const auto path = c.cache / (c.root.stem().wstring() + ext);
            if (isRedirectingReparsePointW(path.wstring())) return {};
            HANDLE input = CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
            if (input == INVALID_HANDLE_VALUE) {
                const DWORD error = GetLastError();
                if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) return {};
                append("-");
                continue;
            }
            BY_HANDLE_FILE_INFORMATION info{};
            FILE_BASIC_INFO times{};
            const bool ok = GetFileInformationByHandle(input, &info) &&
                            GetFileInformationByHandleEx(input, FileBasicInfo, &times, sizeof(times));
            CloseHandle(input);
            if (!ok || info.nFileSizeHigh || info.nFileSizeLow > 4 * 1024 * 1024) return {};
            append(std::to_string((uint64_t(info.nFileIndexHigh) << 32) | info.nFileIndexLow));
            append(std::to_string(times.ChangeTime.QuadPart));
            append(std::to_string(times.LastWriteTime.QuadPart));
            append(std::to_string(info.nFileSizeLow));
        }
    }
    std::map<std::wstring, std::string> stamps;
    // Let the filesystem filter large image/data directories. Do not
    // materialize a filesystem::path for every unrelated entry on each edit.
    for (const auto* pattern : {L"*.cls", L"*.sty"}) {
        WIN32_FIND_DATAW file{};
        HANDLE scan = FindFirstFileExW((c.root.parent_path() / pattern).c_str(), FindExInfoBasic,
                                       &file, FindExSearchNameMatch, nullptr, 0);
        if (scan == INVALID_HANDLE_VALUE) {
            if (GetLastError() != ERROR_FILE_NOT_FOUND) return {};
            continue;
        }
        do {
            const auto name = toLowerWide(file.cFileName);
            if (!name.ends_with(L".cls") && !name.ends_with(L".sty")) continue;
            if ((file.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
                isRedirectingReparsePointAttrW((c.root.parent_path() / file.cFileName).wstring(), file.dwFileAttributes)) {
                FindClose(scan);
                return {};
            }
            auto size = (uint64_t(file.nFileSizeHigh) << 32) | file.nFileSizeLow;
            auto date = (uint64_t(file.ftLastWriteTime.dwHighDateTime) << 32) | file.ftLastWriteTime.dwLowDateTime;
            stamps[name] = std::to_string(size) + ":" + std::to_string(date);
        } while (FindNextFileW(scan, &file));
        const DWORD error = GetLastError();
        FindClose(scan);
        if (error != ERROR_NO_MORE_FILES) return {};
    }
    for (const auto& [name, stamp] : stamps) { append(wideToUtf8(name)); append(stamp); }
    return sha256Hex(bytes);
}
bool safePreviewPath(const fs::path& path) {
    if (!path.is_absolute() || path != path.lexically_normal()) return false;
    fs::path cur = path.root_path();
    for (const auto& part : path.relative_path()) {
        cur /= part;
        if (isRedirectingReparsePointW(cur.wstring())) return false;
    }
    return true;
}
bool previewWrite(const fs::path& file, const std::string& bytes, bool replace = false) {
    const auto tmp = file.wstring() + L".tmp";
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD wrote = 0;
    bool ok = WriteFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &wrote, nullptr) && wrote == bytes.size();
    CloseHandle(h);
    if (ok && MoveFileExW(tmp.c_str(), file.c_str(), MOVEFILE_WRITE_THROUGH | (replace ? MOVEFILE_REPLACE_EXISTING : 0))) return true;
    DeleteFileW(tmp.c_str());
    return false;
}
struct PreviewProcess : EnginePipes {
    std::string tail;
    bool launch(const PreviewConfig& c, const fs::path& dir, const std::wstring& args) {
        auto env = buildEnvBlockPrepend({{L"TEXINPUTS", L".;" + c.root.parent_path().wstring()}}, true,
            toLowerWide(fs::path(c.engine).filename().wstring()) == L"xelatex.exe" ? fontCacheFor(c.engine, c.profile) : std::wstring{}, !texLiveRoot(c.engine).empty() && !c.fmt, c.liveSlide);
        std::wstring command = quoteArg(c.engine) + L" -no-shell-escape -halt-on-error -synctex=0 " + args;
        return start(c.engine, dir, std::move(command), env);
    }

    // Only active while TeX is running. Idle READY workers sleep on a condition variable.
    bool drain(const std::string& marker, bool untilReady, TimePoint& ack,
               const std::atomic<uint64_t>& epoch, uint64_t expected, int seconds = 15,
               const std::atomic<bool>* cancelled = nullptr,
               const std::atomic<int>* latest = nullptr, int expectedRevision = 0) {
        const auto deadline = PreviewClock::now() + std::chrono::seconds(seconds);
        char buf[8192];
        while (epoch.load() == expected && (!cancelled || !cancelled->load()) &&
               (!latest || latest->load() == expectedRevision) && PreviewClock::now() < deadline) {
            DWORD available = 0, n = 0;
            if (PeekNamedPipe(output.value, nullptr, 0, nullptr, &available, nullptr) && available) {
                if (!ReadFile(output.value, buf, (std::min)(available, DWORD(sizeof(buf))), &n, nullptr)) break;
                tail.append(buf, n);
                if (!marker.empty() && ack == TimePoint{} && tail.find(marker) != std::string::npos) {
                    ack = PreviewClock::now();
                    if (untilReady) return true;
                }
                if (tail.size() > (cancelled ? 1024u * 1024u : 32768u)) tail.erase(0, tail.size() - 16384);
                continue;
            }
            if (WaitForSingleObject(process.value, 3) == WAIT_OBJECT_0) {
                if (PeekNamedPipe(output.value, nullptr, 0, nullptr, &available, nullptr) && available) continue;
                DWORD code = 1;
                return !untilReady && GetExitCodeProcess(process.value, &code) && code == 0;
            }
        }
        return false;
    }
    void stop() {
        if (job.value) {
            TerminateJobObject(job.value, 1);
            job.close();
            if (process.value) WaitForSingleObject(process.value, 2000);
        }
        process.close(); input.close(); output.close();
    }
    ~PreviewProcess() { stop(); }
};

struct PreviewWorker {
    PreviewProcess proc, converter;
    bool splitXdv = false;
    std::string key = previewToken();
    std::wstring xdvStem = L"driver";
    fs::path dir;
    double readyMs = 0;
    bool keep = false;
    // Prime the stock XDV converter in parallel with XeTeX.
    bool primeConverter(const PreviewConfig& c, bool document = false, SIZE_T standbyLimit = 0) {
        if (toLowerWide(fs::path(c.engine).filename().wstring()) != L"xelatex.exe" ||
            texLiveRoot(c.engine).empty()) return false;
        const auto exe = fs::path(c.engine).parent_path() / L"xdvipdfmx.exe";
        auto env = buildEnvBlockPrepend({{L"TEXINPUTS", L".;" + c.root.parent_path().wstring()}}, true,
                                       fontCacheFor(c.engine, c.profile));
        return converter.start(exe.wstring(), dir, quoteArg(exe.wstring()) + (document ? L" -q -o driver.pdf" : L" -q -z 1 -o driver.pdf"), env, standbyLimit);
    }

    bool convert(const std::atomic<uint64_t>& epoch, uint64_t version,
                 const std::atomic<bool>* cancelled = nullptr, const std::wstring& stem = L"driver",
                 const fs::path& inputDir = {}, const std::string* stream = nullptr,
                 const std::atomic<int>* latest = nullptr, int expectedRevision = 0) {
        if (!splitXdv) return true;
        if (version != epoch.load() || !safePreviewPath(dir)) return false;
        std::string disk;
        if (!stream && !readFileBytesFastW(((inputDir.empty() ? dir : inputDir) / (stem + L".xdv")).wstring(),
                                          disk, 64 * 1024 * 1024, true)) return false;
        const auto& xdv = stream ? *stream : disk;
        if (xdv.empty()) return false;
        SetPriorityClass(converter.process.value, NORMAL_PRIORITY_CLASS);
        // Drain diagnostics while writing. On timeout/cancel the job closure
        // breaks the write even if the converter stopped reading mid-stream.
        bool sent = false;
        std::thread send([&] {
            DWORD count = 0;
            sent = WriteFile(converter.input.value, xdv.data(), DWORD(xdv.size()), &count, nullptr)
                && count == xdv.size();
            converter.input.close();
        });
        TimePoint unused;
        bool ok = converter.drain("", false, unused, epoch, version, 15, cancelled, latest, expectedRevision);
        if (!ok) TerminateJobObject(converter.job.value, 1);
        send.join();
        return sent && ok;
    }

    ~PreviewWorker() {
        converter.stop();
        proc.stop();
        if (!dir.empty() && safePreviewPath(dir)) {
            std::error_code ec;
            if (!keep) fs::remove_all(dir, ec);
            else {
                for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
                    if (it->path().filename() != L"driver.pdf") fs::remove(it->path(), ec);
                }
            }
        }
    }
};
#ifdef TEXLINE_WARM_DOCUMENT
#include "warm_document.inc"
#endif
struct Fragment {
    int revision = 0;
    bool hit = false;
    std::string piece;
};
#include "slide_session.inc"
Json previewEvent(const PreviewConfig& c, const Fragment& f, const std::string& reason) {
    Json e = Json::object();
    e["generation"] = c.generation; e["revision"] = f.revision; e["preambleHash"] = c.hash;
    e["previewPage"] = 2; e["readyHit"] = f.hit; e["pdfPath"] = "";
    e["workerReadyMs"] = 0; e["executionMs"] = 0; e["finalTailMs"] = 0;
    e["outcome"] = "miss"; e["fallbackReason"] = reason;
    return e;
}
} // namespace

struct PreviewManager::State {
    std::mutex mutex;
    std::condition_variable wake;
    std::atomic<uint64_t> epoch{0};
    // A kernel event lets a parked slide worker sleep on both new work
    // and Windows memory pressure, without a polling timer or another thread.
    UniquePipe deckWake;
    void notify() {
        if (deckWake.value) SetEvent(deckWake.value);
        wake.notify_all();
    }
    std::optional<PreviewConfig> active;
    std::shared_ptr<TexStartup> startup;
    std::optional<Fragment> newest;
    bool closing = false, warm = false;
    std::atomic<int> revision{-1};
    TimePoint expires{};
    std::deque<fs::path> published, slidePdfs;
    std::unordered_set<std::string> failedFormats;
    std::map<std::string, fs::path> formats;
    std::thread coordinator;

    void reset(bool release) {
        ++epoch;
        startup.reset();
        warm = false;
        newest.reset();
        if (release) { active.reset(); revision = -1; }
        notify();
    }
    ~State() {
        { std::lock_guard lock(mutex); closing = true; reset(true); }
        if (coordinator.joinable()) coordinator.join();
        std::error_code ec;
        published.insert(published.end(), slidePdfs.begin(), slidePdfs.end());
        for (const auto& pdf : published) if (safePreviewPath(pdf)) fs::remove_all(pdf.parent_path(), ec);
        for (const auto& item : formats) if (safePreviewPath(item.second)) fs::remove(item.second, ec);
    }

    void rejectFormat(const PreviewConfig& c) {
        failedFormats.insert(c.hash);
        const auto stamp = c.previews.parent_path() / (utf8ToWide(c.hash) + L".fmt-failed");
        if (safePreviewPath(stamp)) previewWrite(stamp, "failed\n");
    }

    // Formats are trusted only when this process created them. Never load a project-supplied dump.
    bool useFormat(const PreviewConfig& c, const fs::path& dir, uint64_t version) {
        if (!c.fmt || failedFormats.contains(c.hash)) return false;
        const auto stamp = c.previews.parent_path() / (utf8ToWide(c.hash) + L".fmt-failed");
        if (GetFileAttributesW(stamp.c_str()) != INVALID_FILE_ATTRIBUTES) {
            failedFormats.insert(c.hash);
            return false;
        }
        const auto fmt = dir / L"warm.fmt";
        if (auto it = formats.find(c.hash); it != formats.end()) {
            if (copyFileAtomicWithRetry(it->second.wstring(), fmt.wstring())) return true;
            formats.erase(it);
        }
        PreviewProcess builder;
        TimePoint unused;
        uint64_t date, size;
        const bool built = builder.launch(c, dir, L"-ini -interaction=nonstopmode -jobname=warm &pdflatex mylatexformat.ltx driver.tex")
            && builder.drain("", false, unused, epoch, version, 30)
            && statRegularFileW(fmt.wstring(), date, size) && size > 0;
        if (version != epoch.load()) return false;
        if (built) {
            const auto saved = c.previews.parent_path() / (dir.filename().wstring() + L".fmt");
            if (CopyFileW(fmt.c_str(), saved.c_str(), TRUE)) {
                if (formats.size() >= 4) {
                    DeleteFileW(formats.begin()->second.c_str());
                    formats.erase(formats.begin());
                }
                formats[c.hash] = saved;
                return true;
            }
        }
        rejectFormat(c);
        return false;
    }

    std::unique_ptr<PreviewWorker> prewarm(const PreviewConfig& c, uint64_t version) {
        const auto start = PreviewClock::now();
        for (int attempt = 0; attempt < 2 && version == epoch.load(); ++attempt) {
            auto worker = std::make_unique<PreviewWorker>();
            if (worker->key.empty() || !safePreviewPath(c.previews)) return {};
            std::error_code ec;
            fs::create_directories(c.previews, ec);
            const auto dir = c.previews / utf8ToWide(worker->key);
            if (ec || !fs::create_directory(dir, ec) || !safePreviewPath(dir)) return {};
            worker->dir = dir;
            for (auto suffix : {L".aux", L".bbl"}) {
                auto file = c.cache / (c.root.stem().wstring() + suffix);
                uint64_t stamp, size;
                if (!statRegularFileW(file.wstring(), stamp, size)) file = c.root.parent_path() / file.filename();
                if (statRegularFileW(file.wstring(), stamp, size) &&
                    !copyFileAtomicWithRetry(file.wstring(), (dir / (std::wstring(L"driver") + suffix)).wstring())) return {};
            }
            std::string sample = "TeX $x^2+\\sum_{i=1}^n i$";
            if (c.cjk) sample += " 中文";
            if (c.slides) sample = "\\begin{frame}\n" + sample + "\n\\end{frame}";
            else sample = "\\thispagestyle{empty}\n" + sample;
            auto driver = c.preamble + "\n\\begin{document}\n" + sample + "\n\\clearpage\n"
                 "\\typeout{TEXLINE-READY-" + worker->key + "}\\read-1 to\\TexlineGo\n"
                 "\\input{piece.tex}\n\\typeout{TEXLINE-ACK-" + worker->key + "}\n\\end{document}\n";
            if (!previewWrite(dir / L"driver.tex", driver)) return {};
            bool fmt = useFormat(c, dir, version);
            if (version != epoch.load()) return {};
            worker->splitXdv = worker->primeConverter(c);
            TimePoint ack;
            if (worker->proc.launch(c, dir, fmt ? L"-interaction=scrollmode -fmt=./warm driver.tex" :
                                                  worker->splitXdv ? L"-no-pdf -interaction=scrollmode driver.tex" :
                                                  L"-interaction=scrollmode driver.tex")) {
                if (worker->proc.drain("TEXLINE-READY-" + worker->key, true, ack, epoch, version, 90)) {
                    worker->readyMs = elapsedMs(start);
                    return worker;
                }
            }
            if (!fmt || epoch.load() != version) break;
            rejectFormat(c);
        }
        return {};
    }

    void execute(const PreviewConfig& c, Fragment f, std::shared_ptr<PreviewWorker> worker, uint64_t version) {
        Json result = previewEvent(c, f, "execution");
        auto& proc = worker->proc;
        const auto file = worker->dir / L"driver.pdf";
        const auto start = PreviewClock::now();
        TimePoint ack;
        DWORD n = 0;
        SetPriorityClass(proc.process.value, NORMAL_PRIORITY_CLASS);
        if (version == epoch.load() && safePreviewPath(worker->dir) &&
            previewWrite(worker->dir / L"piece.tex", f.piece) &&
            WriteFile(proc.input.value, "go\n", 3, &n, nullptr) && n == 3) {
            proc.input.close();
            if (proc.drain("TEXLINE-ACK-" + worker->key, false, ack, epoch, version) && worker->convert(epoch, version, nullptr, worker->xdvStem)) {
                std::string pdf;
                if (ack != TimePoint{} && readFileBytesFastW(file.wstring(), pdf, 64 * 1024 * 1024, true) &&
                    pdf.starts_with("%PDF-") && trimSv(pdf).ends_with("%%EOF")) {
                    result["outcome"] = "ok"; result["pdfPath"] = wideToUtf8(file.wstring());
                    result.obj.erase("fallbackReason");
                }
            }
        }
        result["workerReadyMs"] = worker->readyMs;
        result["executionMs"] = elapsedMs(start);
        if (ack != TimePoint{}) result["finalTailMs"] = elapsedMs(ack);
        fs::path evicted;
        {
            std::lock_guard lock(mutex);
            if (epoch.load() == version && revision == f.revision) {
                if (!result["pdfPath"].str.empty()) {
                    worker->keep = true;
                    published.push_back(file);
                    if (published.size() > 32) { evicted = published.front(); published.pop_front(); }
                }
                c.emit("tex.preview.done", result);
            }

        }
        if (!evicted.empty() && safePreviewPath(evicted)) {
            std::error_code ec; fs::remove_all(evicted.parent_path(), ec);
        }
    }

    // One active edit session, one standby. A requested TeX fragment
    // borrows the budget exclusively. No process is spawned just to open a file.
    void loop() {
        std::unique_ptr<SlideSession> deck;
        std::unique_lock lock(mutex);
        while (!closing) {
            if (deck && (deck->epoch != epoch.load() ||
                         (!newest && PreviewClock::now() >= deck->retireAt))) {
                auto retired = std::move(deck);
                lock.unlock();
                retired.reset();
                lock.lock();
                continue;
            }
            if (deck && !newest) {
                if (!deck->trimmed && PreviewClock::now() >= deck->trimAt) {
                    lock.unlock();
                    if (!deck->trim()) deck.reset();
                    lock.lock();
                    continue;
                }
                if (!deckWake.value) deckWake.value = CreateEventW(nullptr, FALSE, FALSE, nullptr);
                const auto until = deck->trimmed ? deck->retireAt : deck->trimAt;
                if (!deckWake.value) {
                    wake.wait_until(lock, until);
                    continue;
                }
                // Reset only while locked, after checking newest and epoch.
                ResetEvent(deckWake.value);
                HANDLE handles[] = {deckWake.value, deck->pressure.value};
                const auto ms = std::chrono::ceil<std::chrono::milliseconds>(until - PreviewClock::now()).count();
                if (ms <= 0) continue;
                lock.unlock();
                auto signal = WaitForMultipleObjects(handles[1] ? 2 : 1, handles, FALSE, DWORD(ms));
                if (signal != WAIT_OBJECT_0 && signal != WAIT_TIMEOUT) deck.reset();
                lock.lock();
                continue;
            }
            if (active && active->liveSlide && (newest || warm)) {
                const auto c = *active;
                const auto version = epoch.load();
                warm = false;
                if (!deck) {
                    deck = std::make_unique<SlideSession>();
                    deck->epoch = version;
                    const bool requested = newest.has_value();
                    lock.unlock();
                    const bool ready = (requested || deck->canStandBy()) && deck->launch(c, epoch);
                    lock.lock();
                    if (version != epoch.load()) continue;
                    if (!ready) {
                        if (newest) c.emit("tex.preview.done", previewEvent(c, *newest, "slide-start"));
                        newest.reset();
                        // An uninitialised deck has no lease and is retired above.
                        continue;
                    }
                    if (!newest) {
                        deck->standby();
                        continue;
                    }
                }
                // Coalesce even the edits that arrived while loading the class.
                Fragment f = std::move(*newest);
                newest.reset();
                f.hit = deck->turns > 0;
                lock.unlock();
                Json result = previewEvent(c, f, "slide");
                const auto status = deck->run(c, f, epoch, revision, result);
                if (status == SlideSession::Superseded) {
                    if (version != epoch.load() || !deck->withinLimits()) deck.reset();
                    lock.lock();
                    continue;
                }
                // Superseded output has consumed its stdin. Retire that converter
                // through the usual sink path and re-prime for the queued edit.
                const bool replaced = status == SlideSession::Discarded;
                bool ok = status == SlideSession::Converted;
                if (ok && version == epoch.load() && revision == f.revision && previewHash(c) != c.hash) {
                    result = previewEvent(c, f, "slide-input-changed");
                    ok = false;
                }
                auto sink = std::move(deck->output);
                lock.lock();
                fs::path evicted;
                if (version == epoch.load() && revision == f.revision) {
                    if (ok) {
                        sink->keep = true;
                        slidePdfs.push_back(sink->dir / L"driver.pdf");
                        if (slidePdfs.size() > 2) { evicted = slidePdfs.front(); slidePdfs.pop_front(); }
                    }
                    c.emit("tex.preview.done", result);
                }
                const bool retain = !c.oneShot && (ok || replaced) && version == epoch.load() && deck->withinLimits();
                deck->standby();
                lock.unlock();
                sink.reset();
                if (!evicted.empty() && safePreviewPath(evicted)) {
                    std::error_code ec; fs::remove_all(evicted.parent_path(), ec);
                }
                if (!retain || version != epoch.load() || !deck->canStandBy() || !deck->primeOutput(c)) deck.reset();
                lock.lock();
                continue;
            }
            if (!active || (!warm && !newest)) {
                if (startup) {
                    if (wake.wait_until(lock, expires) == std::cv_status::timeout &&
                        PreviewClock::now() >= expires) reset(false);
                } else wake.wait(lock);
                continue;
            }
            const auto c = *active;
            const auto version = epoch.load();
            warm = false;
            if (newest) {
                auto old = std::move(startup);
                lock.unlock();
                // Consume the same one-shot slot for explicit typesetting. Never
                // leave a second XeTeX waiting behind the preview.
                auto worker = old && old->fragment ? old->fragment() : nullptr;
                const bool reused = worker && old->ready();
                if (worker && !reused) {
                    // A manual request during startup must not throw away
                    // the already running CJK font and package load.
                    const auto start = PreviewClock::now();
                    TimePoint ack;
                    SetPriorityClass(worker->proc.process.value, NORMAL_PRIORITY_CLASS);
                    if (!worker->proc.drain("TXL-BODY-" + worker->key, true, ack, epoch, version, 90))
                        worker.reset();
                    else worker->readyMs = elapsedMs(start);
                }
                old.reset();
                if (!worker && epoch.load() == version) worker = prewarm(c, version);
                lock.lock();
                if (epoch.load() != version || !newest) continue;
                Fragment f = std::move(*newest);
                f.hit = reused;
                newest.reset();
                if (!worker) {
                    c.emit("tex.preview.done", previewEvent(c, f, "prewarm"));
                    continue;
                }
                Json ev = Json::object();
                ev["generation"] = c.generation;
                ev["preambleHash"] = c.hash;
                ev["workerReadyMs"] = worker->readyMs;
                c.emit("tex.preview.ready", ev);
                lock.unlock();
                execute(c, std::move(f), std::move(worker), version);
                lock.lock();
                continue;
            }
            if (startup && (!startup->checkpointLine || !c.editLine ||
                            c.editLine >= startup->checkpointLine)) continue;
            auto old = std::move(startup);
            lock.unlock();
            old.reset();
            std::shared_ptr<TexStartup> slot;
#ifdef TEXLINE_WARM_DOCUMENT
            if (TexStartup::eligible(c.root,c.engine) && safePreviewPath(c.previews)) {
                std::error_code ec;
                fs::create_directories(c.previews,ec);
                if (!ec && safePreviewPath(c.previews) && epoch.load() == version) {
                    slot = std::make_shared<TexStartup>();
                    slot->root = c.root; slot->cache = c.cache; slot->exe = c.engine;
                    primeDocument(c,*slot);
                    if (!slot->document) slot.reset();
                }
            }
#endif
            if (!slot && epoch.load() == version)
                slot = TexStartup::prepare(c.root, c.cache, c.engine, c.profile);
            lock.lock();
            if (epoch.load() != version || PreviewClock::now() >= expires) continue;
            startup = std::move(slot);
        }
    }
};

PreviewManager::PreviewManager() : state(std::make_unique<State>()) {}
PreviewManager::~PreviewManager() = default;

Json PreviewManager::prepare(const TexToolchain& tc, const std::wstring& root, const std::wstring& userDataDir,
                             bool isolated, const Json& params, Emit emit) {
    Json result = Json::object();
    result["ok"] = false;
    PreviewConfig c;
    c.profile = userDataDir;
    c.root = fs::path(root).lexically_normal();
    uint64_t sourceTime, sourceSize;
    if (!safePreviewPath(c.root) || !statRegularFileW(c.root.wstring(), sourceTime, sourceSize) ||
        toLowerWide(c.root.extension().wstring()) != L".tex" ||
        !params.get("preamble") || !params.get("generation")) return result;
    c.generation = params.get("generation")->asInt();
    c.preamble = params.get("preamble")->asString();
    if (c.preamble.empty() || c.preamble.size() > 512 * 1024 || c.preamble.find('\0') != std::string::npos) return result;
    std::wstring detected;
    std::string engine;
    detectRootAndEngine(root, params.get("engine") ? params.get("engine")->asString() : "auto", detected, engine);
    if (toLowerWide(detected) != toLowerWide(root)) return result;
    if (engine == "pdflatex") c.engine = tc.pdflatex;
    if (engine == "xelatex") c.engine = tc.xelatex;
    if (engine == "lualatex") c.engine = tc.lualatex;
    if (c.engine.empty()) return result;
    auto has = [&](const char* s) { return c.preamble.find(s) != std::string::npos; };
    c.slides = params.get("slides") && params.get("slides")->asBool();
    bool disposable = engine == "xelatex";
#ifdef TEXLINE_PDF_TRIAL
    // The local pdfTeX engine starts directly from its pinned format. Do not
    // prepare a second stock process during ordinary typing in this mode.
    disposable = disposable || (engine == "pdflatex" &&
        _wcsicmp(c.engine.c_str(), (trial::bin + L"\\pdflatex.exe").c_str())==0);
#endif
    c.oneShot = trialEngineAvailable() && disposable && params.get("oneShot") && params.get("oneShot")->asBool();
    c.cjk = engine != "pdflatex" && (has("ctex") || has("xeCJK") || has("luatexja"));
    c.fmt = engine == "pdflatex" && !has("biblatex") && !has("fontspec") && !has("ctex") &&
        !has("\\catcode") && !has("\\write18") && !has("\\endofdump");
    c.liveSlide = c.slides && engine == "xelatex" && !texLiveRoot(c.engine).empty() &&
        params.get("liveSlide") && params.get("liveSlide")->asBool();
    c.cache = resolveBuildCacheDirW(c.root.parent_path().wstring(), userDataDir, isolated);
    c.hash = previewHash(c);
    if (c.hash.empty()) return result;
    c.previews = c.cache / L"v22" / utf8ToWide(sha256Hex(wideToUtf8(toLowerWide(root))).substr(0, 16)) / L"previews";
    c.emit = std::move(emit);
    std::lock_guard lock(state->mutex);
    if (!state->active || state->active->generation != c.generation || state->active->hash != c.hash ||
        state->active->previews != c.previews || state->active->oneShot != c.oneShot) {
        state->reset(true);
        state->active = c;
    }
    if (!c.oneShot && c.liveSlide && params.get("warmSlide") && params.get("warmSlide")->asBool() &&
        state->revision < 0 && !state->newest) state->warm = true;
    if (!c.oneShot && !c.liveSlide && params.get("editing") && params.get("editing")->asBool()) {
        state->active->editLine = params.get("editLine") ? params.get("editLine")->asInt() : 0;
        state->warm = true;
        state->expires = PreviewClock::now() + std::chrono::seconds(12);
    }
    if (!state->coordinator.joinable()) state->coordinator = std::thread(&State::loop, state.get());
    state->notify();
    const auto& slot = state->startup;
    result["ok"] = true; result["preambleHash"] = c.hash;
    result["ready"] = false;
    result["liveSlide"] = c.liveSlide;
    result["warmDocument"] = slot && slot->ready && slot->ready() &&
        (!slot->checkpointLine || state->active->editLine >= slot->checkpointLine);
    return result;
}

Json PreviewManager::request(const Json& params) {
    Json reply = Json::object();
    reply["ok"] = false;
    std::lock_guard lock(state->mutex);
    if (!state->active || !params.get("generation") || !params.get("revision") ||
        !params.get("preambleHash") || !params.get("source")) return reply;
    const auto& c = *state->active;
    Fragment f;
    f.revision = params.get("revision")->asInt();
    auto source = params.get("source")->asString();
    if (params.get("generation")->asInt() != c.generation || f.revision <= state->revision ||
        source.empty() || source.size() > 256 * 1024 || source.find('\0') != std::string::npos) return reply;
    if (params.get("preambleHash")->asString() != c.hash || previewHash(c) != c.hash) {
        c.emit("tex.preview.done", previewEvent(c, f, "preamble"));
        state->reset(true);
        return reply;
    }
    if (!c.slides) f.piece += "\\pagestyle{empty}\\thispagestyle{empty}\n";
    if (auto counters = params.get("counters")) {
        for (const auto& [name, value] : counters->obj) {
            if (name.empty() || name.size() > 32 || name.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") != std::string::npos ||
                value.type != Json::Number || !(value.num >= 0 && value.num < 10000000) || value.num != std::floor(value.num)) continue;
            f.piece += "\\ifcsname c@" + name + "\\endcsname\\setcounter{" + name + "}{" + std::to_string(value.asInt()) + "}\\fi\n";
        }
    }
    f.piece += source + "\n\\par\\clearpage\n";
    f.hit = false;
    state->revision = f.revision;
    state->newest = std::move(f);
    state->warm = false;
    state->notify();
    reply["ok"] = true;
    return reply;
}

std::shared_ptr<TexStartup> PreviewManager::beginCompile() {
    std::lock_guard lock(state->mutex);
    auto startup = std::move(state->startup);
    state->reset(true);
    return startup;
}

void PreviewManager::cancel(bool release) {
    std::lock_guard lock(state->mutex);
    state->reset(release);
}

bool PreviewManager::allowsPdf(const std::wstring& path) {
    std::lock_guard lock(state->mutex);
    const fs::path file(path);
    auto& queue = std::find(state->slidePdfs.begin(), state->slidePdfs.end(), file) != state->slidePdfs.end()
        ? state->slidePdfs : state->published;
    auto hit = std::find(queue.begin(), queue.end(), file);
    if (hit == queue.end() || file.filename() != L"driver.pdf" || !safePreviewPath(file)) return false;
    // A hard link must not turn a previously approved worker path into an alias for another PDF.
    HANDLE handle = CreateFileW(file.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_DELETE,
                                nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle == INVALID_HANDLE_VALUE) return false;
    BY_HANDLE_FILE_INFORMATION info{};
    bool allowed = GetFileInformationByHandle(handle, &info) && info.nNumberOfLinks == 1 &&
        !(info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT));
    CloseHandle(handle);
    if (!allowed) return false;
    queue.erase(hit);
    queue.push_back(file);
    return true;
}
} // namespace texline
