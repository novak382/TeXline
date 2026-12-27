#include "extra_ops.h"
#include "version_gen.h"
#include <shobjidl.h>
#include <winhttp.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <optional>
#include <sstream>

namespace fs = std::filesystem;

namespace texline {

bool writeFileUtf8Atomic(const std::wstring& path, const std::string& content, std::string& err,
                                bool prependBom, bool failIfExists, bool* outExistsConflict,
                                const std::string& verifyExpectedSha, std::string* outActualSha,
                                const std::function<bool()>& validate) {
    if (outExistsConflict) *outExistsConflict = false;
    static std::atomic<uint64_t> tmpSeq{0};
    std::wstring tmp = path + L".texline." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++tmpSeq) + L".tmp";
    std::string bomBuf; if (prependBom) { bomBuf.reserve(content.size() + 3); bomBuf.append("\xEF\xBB\xBF", 3); bomBuf.append(content); }
    const std::string& ref = prependBom ? bomBuf : content;
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) { err = "Cannot create temporary file for saving"; return false; }
    size_t off = 0; bool ok = true;
    while (off < ref.size()) {
        DWORD wr = 0, ch = (DWORD)std::min<size_t>(ref.size() - off, 65536);
        if (!WriteFile(h, ref.data() + off, ch, &wr, nullptr) || wr == 0) { ok = false; break; }
        off += wr;
    }
    if (ok && !FlushFileBuffers(h)) ok = false;
    CloseHandle(h);
    if (!ok) { DeleteFileW(tmp.c_str()); err = "Failed writing or flushing file contents"; return false; }
    // Bound lock storage even for arbitrary remote paths. Collisions only serialize unrelated saves.
    static std::mutex commits[64];
    std::error_code pathError;
    // ReplaceFileW can briefly deny opens of the leaf. Its resolved parent and name
    // remain stable even while another writer is committing or creating the file.
    auto target = fs::absolute(path, pathError);
    auto key = pathError ? std::wstring{} :
        (fs::canonical(target.parent_path(), pathError) / target.filename()).wstring();
    if (pathError || key.empty()) { DeleteFileW(tmp.c_str()); err = "Cannot resolve save path"; return false; }
    CharLowerBuffW(key.data(), DWORD(key.size()));
    std::lock_guard commit(commits[std::hash<std::wstring>{}(key) % std::size(commits)]);
    if (validate && !validate()) { DeleteFileW(tmp.c_str()); err = "Unsafe save path"; return false; }
    if (!verifyExpectedSha.empty()) {
        auto readHash = [&](const std::wstring& file, std::string& hash, bool* same = nullptr) {
            std::string bytes;
            if (!readFileBytesFastW(file, bytes, 128ULL * 1024 * 1024, true)) return false;
            hash = sha256Hex(bytes);
            if (same) *same = bytes == ref;
            return !hash.empty();
        };
        std::error_code ec;
        if (!fs::exists(path, ec)) {
            DeleteFileW(tmp.c_str());
            if (outExistsConflict) *outExistsConflict = true;
            if (outActualSha) outActualSha->clear();
            err = "Target file disappeared before save";
            return false;
        }
        std::string curSha;
        bool unchanged = false;
        if (!readHash(path, curSha, &unchanged)) {
            DeleteFileW(tmp.c_str());
            err = "Cannot verify existing file before save";
            return false;
        }
        if (curSha != verifyExpectedSha) {
            DeleteFileW(tmp.c_str());
            if (outExistsConflict) *outExistsConflict = true;
            if (outActualSha) *outActualSha = std::move(curSha);
            err = "Target file changed concurrently";
            return false;
        }
        if (unchanged) { DeleteFileW(tmp.c_str()); return true; }
        std::wstring bak = path + L".texline." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++tmpSeq) + L".bak";
        bool repOk = false;
        DWORD repErr = 0;
        for (int attempt = 0; attempt < 5; ++attempt) {
            // An external writer may finish during a sharing-violation retry.
            // Never replace it or recycle a recovery file from a previous run.
            if (fs::exists(bak, ec) || ec) { repErr = ERROR_FILE_EXISTS; break; }
            if (attempt && ((validate && !validate()) || !readHash(path, curSha) || curSha != verifyExpectedSha)) {
                DeleteFileW(tmp.c_str());
                if (outExistsConflict) *outExistsConflict = true;
                if (outActualSha) outActualSha->clear();
                err = "Target file changed concurrently";
                return false;
            }
            if (ReplaceFileW(path.c_str(), tmp.c_str(), bak.c_str(), REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr)) { repOk = true; break; }
            repErr = GetLastError();
            if (repErr != ERROR_SHARING_VIOLATION && repErr != ERROR_LOCK_VIOLATION) break;
            Sleep(100 + attempt * 80);
        }
        if (!repOk) {
            // Win32 1177 (ERROR_UNABLE_TO_MOVE_REPLACEMENT_2) or 1176 can leave the sole surviving original at bak!
            std::error_code rec;
            bool pathStillThere = fs::exists(path, rec);
            bool bakThere = fs::exists(bak, rec);
            if (repErr != ERROR_FILE_EXISTS && !pathStillThere && bakThere) {
                if (MoveFileExW(bak.c_str(), path.c_str(), MOVEFILE_WRITE_THROUGH)) {
                    DeleteFileW(tmp.c_str());
                    err = "Atomic save failed and original file was restored (Win32 error " + std::to_string(repErr) + ")";
                    return false;
                }
                err = "Atomic save failed (Win32 error " + std::to_string(repErr) + "); original preserved at " + wideToUtf8(bak);
                return false;
            }
            if (repErr == ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 || repErr == ERROR_UNABLE_TO_MOVE_REPLACEMENT) {
                err = "Atomic save incomplete (Win32 error " + std::to_string(repErr) + "); recovery files preserved";
                return false;
            }
            DeleteFileW(tmp.c_str());
            if (bakThere) { err = "TEXLINE_SOURCE_RECOVERY:" + wideToUtf8(bak); return false; }
            err = "Verified atomic replace failed (Win32 error " + std::to_string(repErr) + ")";
            return false;
        }
        // An editor can keep writing to a shared handle *after* the swap.
        // Ensure no such writer exists before discarding the displaced file.
        HANDLE guard = CreateFileW(bak.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
            nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        std::string bakSha;
        bool bakOk = guard != INVALID_HANDLE_VALUE && readHash(bak, bakSha);
        if (!bakOk || bakSha != verifyExpectedSha) {
            if (guard != INVALID_HANDLE_VALUE) CloseHandle(guard);
            // Do not roll back over a *third* writer. Check the published file,
            // and retain the exact displaced bytes even if the name changes
            // between that check and rollback.
            std::string published;
            bool ours = false;
            if ((validate && !validate()) || !readHash(path, published, &ours) || !ours ||
                !ReplaceFileW(path.c_str(), bak.c_str(), tmp.c_str(), REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr)) {
                err = "TEXLINE_SOURCE_RECOVERY:" + wideToUtf8(bak);
                return false;
            }
            if (!readHash(tmp, published, &ours) || !ours) {
                err = "TEXLINE_SOURCE_RECOVERY:" + wideToUtf8(tmp);
                return false;
            }
            DeleteFileW(tmp.c_str());
            if (outExistsConflict) *outExistsConflict = true;
            if (outActualSha) *outActualSha = bakOk ? std::move(bakSha) : std::string();
            err = "Target file changed concurrently during replace";
            return false;
        }
        DeleteFileW(bak.c_str());
        CloseHandle(guard);
        return true;
    }
    DWORD moveFlags = failIfExists ? MOVEFILE_WRITE_THROUGH : (MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    bool mvOk = false; DWORD lastLe = 0;
    for (int attempt = 0; attempt < 5; ++attempt) {
        if (MoveFileExW(tmp.c_str(), path.c_str(), moveFlags)) { mvOk = true; break; }
        lastLe = GetLastError();
        if (lastLe != ERROR_SHARING_VIOLATION && lastLe != ERROR_LOCK_VIOLATION) break;
        Sleep(100 + attempt * 80);
    }
    if (!mvOk) {
        DeleteFileW(tmp.c_str());
        if (failIfExists && (lastLe == ERROR_ALREADY_EXISTS || lastLe == ERROR_FILE_EXISTS)) { if (outExistsConflict) *outExistsConflict = true; err = "Target file already exists"; return false; }
        err = "Atomic replace failed"; return false;
    }
    return true;
}

static Json errJson(const std::string& msg) {
    Json r = Json::object(); r["ok"] = false; r["error"] = msg; return r;
}

static std::wstring quoteWinArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) return arg;
    std::wstring out = L"\"";
    for (auto it = arg.begin(); ; ++it) {
        size_t bs = 0;
        while (it != arg.end() && *it == L'\\') { ++it; ++bs; }
        if (it == arg.end()) { out.append(bs * 2, L'\\'); break; }
        if (*it == L'"') { out.append(bs * 2 + 1, L'\\'); out.push_back(L'"'); }
        else { out.append(bs, L'\\'); out.push_back(*it); }
    }
    return out + L"\"";
}

static std::wstring findBinary(const std::wstring& name, const std::wstring& extraDir = L"") {
    wchar_t buf[MAX_PATH * 4]{};
    const wchar_t* defExt = (name.find(L'.') == std::wstring::npos) ? L".exe" : nullptr;
    DWORD n = SearchPathW(nullptr, name.c_str(), defExt, (DWORD)std::size(buf), buf, nullptr);
    if (n > 0 && n < std::size(buf)) return std::wstring(buf, n);
    if (!extraDir.empty()) {
        std::error_code ec;
        fs::path p = fs::path(extraDir) / name;
        if (fs::is_regular_file(p, ec)) return p.wstring();
        if (defExt) {
            fs::path pExe = fs::path(extraDir) / (name + defExt);
            if (fs::is_regular_file(pExe, ec)) return pExe.wstring();
        }
    }
    return {};
}

static bool isReparsePoint(const fs::path& p) {
    return isRedirectingReparsePointW(p.wstring());
}

static bool hasNoReparseInAncestors(const fs::path& root) {
    if (root.empty()) return false;
    fs::path acc; std::error_code ec;
    for (const auto& part : root) {
        acc /= part;
        if (acc == root.root_path() || acc == root.root_name()) continue;
        if (fs::exists(acc, ec) && isReparsePoint(acc)) return false;
    }
    return true;
}

static std::string sanitizePathToken(const std::string& raw, const std::string& fallback) {
    std::string out;
    for (unsigned char c : raw) {
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
            out.push_back((char)c);
            if (out.size() >= 64) break;
        }
    }
    return out.empty() ? fallback : out;
}

static bool isSafeProjectRelPath(const std::string& rel) {
    if (rel.empty() || rel.size() > 260 || rel[0] == '/' || rel[0] == '\\' || rel.find(':') != std::string::npos) return false;
    for (unsigned char c : rel) if (c < 0x20 || c == '<' || c == '>' || c == '"' || c == '|' || c == '?' || c == '*') return false;
    for (size_t pos = 0; pos <= rel.size(); ) {
        auto sep = rel.find_first_of("/\\", pos);
        std::string seg = (sep == std::string::npos) ? rel.substr(pos) : rel.substr(pos, sep - pos);
        if (seg.empty() || seg == "." || seg == "..") return false;
        if (sep == std::string::npos) break;
        pos = sep + 1;
    }
    return true;
}

static bool resolveSafePathNoReparse(const fs::path& root, const std::string& relPath, fs::path& outTarget) {
    if (root.empty() || !isSafeProjectRelPath(relPath) || !hasNoReparseInAncestors(root)) return false;
    fs::path cur = root; std::error_code ec;
    for (size_t pos = 0; pos <= relPath.size(); ) {
        auto sep = relPath.find_first_of("/\\", pos);
        std::string seg = (sep == std::string::npos) ? relPath.substr(pos) : relPath.substr(pos, sep - pos);
        if (seg.empty() || seg == "." || seg == "..") return false;
        cur /= utf8ToWide(seg);
        if (fs::exists(cur, ec) && isReparsePoint(cur)) return false;
        if (sep == std::string::npos) break;
        pos = sep + 1;
    }
    outTarget = std::move(cur);
    return true;
}

static bool readAllBytes(const fs::path& p, std::string& out, size_t maxBytes) {
    return readFileBytesFastW(p.wstring(), out, maxBytes, true);
}

static bool writeBytesAtomicUnique(const fs::path& target, const std::string& bytes, std::string& err,
                                   bool failIfExists = false, bool* outExistsConflict = nullptr) {
    if (outExistsConflict) *outExistsConflict = false;
    std::error_code ec; fs::create_directories(target.parent_path(), ec);
    if (!hasNoReparseInAncestors(target.parent_path()) || (fs::exists(target, ec) && isReparsePoint(target))) {
        err = "Refused writing through symlink or junction"; return false;
    }
    static std::atomic<uint64_t> seq{0};
    std::wstring tmp = target.wstring() + L".texline." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++seq) + L".tmp";
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) { err = "Failed creating unique temporary file"; return false; }
    size_t off = 0; bool ok = true;
    while (off < bytes.size()) {
        DWORD wr = 0, chunk = (DWORD)std::min<size_t>(bytes.size() - off, 65536);
        if (!WriteFile(h, bytes.data() + off, chunk, &wr, nullptr) || wr == 0) { ok = false; break; }
        off += wr;
    }
    if (ok && !FlushFileBuffers(h)) ok = false;
    CloseHandle(h);
    if (!ok) { DeleteFileW(tmp.c_str()); err = "Failed writing or flushing file bytes"; return false; }
    DWORD flags = failIfExists ? MOVEFILE_WRITE_THROUGH : (MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    if (!MoveFileExW(tmp.c_str(), target.c_str(), flags)) {
        DWORD le = GetLastError(); DeleteFileW(tmp.c_str());
        if (failIfExists && (le == ERROR_ALREADY_EXISTS || le == ERROR_FILE_EXISTS)) {
            if (outExistsConflict) *outExistsConflict = true;
            err = "Target file already exists"; return false;
        }
        err = "Atomic file replace failed"; return false;
    }
    return true;
}

static bool isValidUtf8Bytes(const std::string& s) {
    size_t i = 0, n = s.size();
    while (i < n) {
        unsigned char c = (unsigned char)s[i];
        if (c < 0x80) { i++; continue; }
        size_t need = 0; uint32_t cp = 0;
        if ((c & 0xE0) == 0xC0) { need = 1; cp = c & 0x1F; if (cp < 2) return false; }
        else if ((c & 0xF0) == 0xE0) { need = 2; cp = c & 0x0F; }
        else if ((c & 0xF8) == 0xF0) { need = 3; cp = c & 0x07; }
        else return false;
        if (i + need >= n) return false;
        for (size_t k = 1; k <= need; k++) {
            unsigned char b = (unsigned char)s[i + k];
            if ((b & 0xC0) != 0x80) return false;
            cp = (cp << 6) | (b & 0x3F);
        }
        if ((need == 2 && (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF))) || (need == 3 && (cp < 0x10000 || cp > 0x10FFFF))) return false;
        i += need + 1;
    }
    return true;
}

Json runProcessArgs(const std::wstring& exePath, const std::vector<std::wstring>& args,
                    const std::wstring& workDir, const std::string& stdinData, DWORD timeoutMs,
                    const std::vector<wchar_t>& environment, HANDLE cancelEvent) {
    Json res = Json::object(); res["ok"] = false; res["exitCode"] = -1; res["stdout"] = ""; res["stderr"] = "";
    std::wstring resolved = (exePath.find_first_of(L"\\/") == std::wstring::npos) ? findBinary(exePath) : exePath;
    if (resolved.empty()) { res["stderr"] = "Executable not found: " + wideToUtf8(exePath); return res; }
    std::wstring cmd = quoteWinArg(resolved);
    for (const auto& a : args) { cmd.push_back(L' '); cmd += quoteWinArg(a); }

    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE hOutR = nullptr, hOutW = nullptr, hErrR = nullptr, hErrW = nullptr, hInR = nullptr, hInW = nullptr;
    if (!CreatePipe(&hOutR, &hOutW, &sa, 0) || !CreatePipe(&hErrR, &hErrW, &sa, 0) || !CreatePipe(&hInR, &hInW, &sa, 0)) {
        for (HANDLE h : {hOutR, hOutW, hErrR, hErrW, hInR, hInW}) if (h) CloseHandle(h);
        return res;
    }
    SetHandleInformation(hOutR, HANDLE_FLAG_INHERIT, 0); SetHandleInformation(hErrR, HANDLE_FLAG_INHERIT, 0); SetHandleInformation(hInW, HANDLE_FLAG_INHERIT, 0);

    HANDLE inheritList[3] = {hInR, hOutW, hErrW};
    SIZE_T attrSize = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
    std::vector<BYTE> attrBuf(attrSize);
    auto* attrList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuf.data());
    bool attrOk = attrSize > 0 && InitializeProcThreadAttributeList(attrList, 1, 0, &attrSize) &&
                  UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritList, sizeof(inheritList), nullptr, nullptr);
    if (!attrOk) {
        for (HANDLE h : {hOutR, hOutW, hErrR, hErrW, hInR, hInW}) CloseHandle(h);
        res["stderr"] = "Failed configuring child handle attribute list"; return res;
    }

    STARTUPINFOEXW si{}; si.StartupInfo.cb = sizeof(si);
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; si.StartupInfo.wShowWindow = SW_HIDE;
    si.StartupInfo.hStdOutput = hOutW; si.StartupInfo.hStdError = hErrW; si.StartupInfo.hStdInput = hInR; si.lpAttributeList = attrList;
    PROCESS_INFORMATION pi{};
    BOOL ok = CreateProcessW(resolved.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                             CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT |
                                 (environment.empty() ? 0 : CREATE_UNICODE_ENVIRONMENT),
                             environment.empty() ? nullptr : const_cast<wchar_t*>(environment.data()),
                             workDir.empty() ? nullptr : workDir.c_str(), &si.StartupInfo, &pi);
    DeleteProcThreadAttributeList(attrList); CloseHandle(hOutW); CloseHandle(hErrW); CloseHandle(hInR);
    if (!ok) { CloseHandle(hOutR); CloseHandle(hErrR); CloseHandle(hInW); res["stderr"] = "CreateProcessW failed"; return res; }

    HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
    bool jobBound = false;
    if (hJob) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{}; jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        jobBound = SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli)) && AssignProcessToJobObject(hJob, pi.hProcess);
    }
    if (!jobBound || ResumeThread(pi.hThread) == (DWORD)-1) {
        TerminateProcess(pi.hProcess, 1); if (hJob) CloseHandle(hJob);
        CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(hOutR); CloseHandle(hErrR); CloseHandle(hInW);
        res["stderr"] = "Failed isolating or resuming child process"; return res;
    }

    static constexpr size_t MAX_PIPE_BYTES = 4 * 1024 * 1024;
    std::string outStr, errStr;
    std::atomic<bool> overflowed{false};
    std::thread tOut([&]() {
        char b[4096]; DWORD n = 0;
        while (ReadFile(hOutR, b, sizeof(b), &n, nullptr) && n > 0) {
            if (outStr.size() + n > MAX_PIPE_BYTES) { overflowed.store(true); TerminateJobObject(hJob, 1); break; }
            outStr.append(b, n);
        }
    });
    std::thread tErr([&]() {
        char b[4096]; DWORD n = 0;
        while (ReadFile(hErrR, b, sizeof(b), &n, nullptr) && n > 0) {
            if (errStr.size() + n > MAX_PIPE_BYTES) { overflowed.store(true); TerminateJobObject(hJob, 1); break; }
            errStr.append(b, n);
        }
    });
    std::thread tIn([&]() {
        for (size_t off = 0; off < stdinData.size(); ) {
            DWORD wr = 0, ch = (DWORD)std::min<size_t>(stdinData.size() - off, 65536);
            if (!WriteFile(hInW, stdinData.data() + off, ch, &wr, nullptr) || wr == 0) break;
            off += wr;
        }
        CloseHandle(hInW);
    });

    HANDLE waitHandles[] = { pi.hProcess, cancelEvent };
    DWORD waitRes = cancelEvent ? WaitForMultipleObjects(2, waitHandles, FALSE, timeoutMs)
                                : WaitForSingleObject(pi.hProcess, timeoutMs);
    if (waitRes != WAIT_OBJECT_0) { TerminateJobObject(hJob, 1); WaitForSingleObject(pi.hProcess, 2000); }
    DWORD code = 1; GetExitCodeProcess(pi.hProcess, &code);
    TerminateJobObject(hJob, 1); CloseHandle(hJob); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    if (tIn.joinable()) tIn.join();
    if (tOut.joinable()) tOut.join();
    if (tErr.joinable()) tErr.join();
    CloseHandle(hOutR); CloseHandle(hErrR);
    if (waitRes == WAIT_TIMEOUT) errStr += "\n[Timed out]";
    if (overflowed.load()) errStr += "\n[Output exceeded 4 MB limit]";
    bool utf8Valid = isValidUtf8Bytes(outStr);

    res["ok"] = (code == 0 && waitRes == WAIT_OBJECT_0 && !overflowed.load()); res["exitCode"] = (int)code;
    res["stdoutUtf8Valid"] = utf8Valid;
    res["stdout"] = utf8Valid ? std::move(outStr) : std::string();
    res["stderr"] = std::move(errStr);
    return res;
}

Json diagnoseEnvironment(const TexToolchain& tc) {
    Json res = Json::object(), items = Json::array();
    res["binDir"] = wideToUtf8(tc.binDir);
    auto check = [&](const char* name, const std::wstring& path, const std::wstring& verArg) {
        Json it = Json::object(); it["name"] = name; it["found"] = !path.empty(); it["path"] = wideToUtf8(path);
        std::string ver;
        if (!path.empty() && !verArg.empty()) {
            Json r = runProcessArgs(path, {verArg}, L"", "", 2500);
            std::string s = r.get("stdout") ? r.get("stdout")->asString() : "";
            ver = s.substr(0, s.find('\n'));
            while (!ver.empty() && (ver.back() == '\r' || ver.back() == ' ')) ver.pop_back();
        }
        it["version"] = ver; items.push(std::move(it));
    };
    check("xelatex", tc.xelatex, L"--version"); check("pdflatex", tc.pdflatex, L"--version");
    check("lualatex", tc.lualatex, L""); check("latexmk", tc.latexmk, L""); check("synctex", tc.synctex, L"");
    check("biber", findBinary(L"biber.exe", tc.binDir), L""); check("bibtex", findBinary(L"bibtex.exe", tc.binDir), L"");
    check("latexdiff", findBinary(L"latexdiff.exe", tc.binDir), L""); check("latexindent", findBinary(L"latexindent.exe", tc.binDir), L"-v");
    check("texlab", findBinary(L"texlab.exe", tc.binDir), L"--version"); check("git", findBinary(L"git.exe"), L"--version");
    res["tools"] = std::move(items);
    return res;
}

Json compileTempTexToPdf(const TexToolchain& tc, const std::wstring& workDir, const std::string& texSource,
                         const std::string& engine, const std::string& jobTag, const std::string& baseName,
                         const std::wstring& userDataDir, bool isolateCache) {
    std::string eng = (engine.empty() || engine == "auto") ? "xelatex" : engine;
    std::wstring exe = (eng == "pdflatex") ? tc.pdflatex : (eng == "lualatex") ? tc.lualatex : (eng == "latexmk") ? tc.latexmk : tc.xelatex;
    if (exe.empty()) exe = !tc.xelatex.empty() ? tc.xelatex : tc.pdflatex;
    if (exe.empty()) return errJson("TeX compiler not found");

    std::error_code ec;
    fs::path baseDir = workDir.empty() ? fs::temp_directory_path(ec) : fs::path(workDir);
    std::string safeTag = sanitizePathToken(jobTag, "snippet"), safeBase = sanitizePathToken(baseName, "preview");
    bool usePrivate = isolateCache && !userDataDir.empty() && !workDir.empty();
    fs::path cacheRoot = usePrivate ? fs::path(resolveBuildCacheDirW(baseDir.wstring(), userDataDir, true)) : (baseDir / L".texline-cache");
    fs::path outDir = cacheRoot / utf8ToWide(safeTag);
    if (!hasNoReparseInAncestors(cacheRoot) || (fs::exists(cacheRoot, ec) && isReparsePoint(cacheRoot)) || (fs::exists(outDir, ec) && isReparsePoint(outDir)))
        return errJson("Refusing to compile into symlinked cache directory");
    fs::create_directories(outDir, ec);
    std::wstring wBase = utf8ToWide(safeBase);
    fs::path texFile = outDir / (wBase + L".tex");
    if (fs::exists(texFile, ec) && isReparsePoint(texFile)) return errJson("Refusing to overwrite symlinked TeX file");
    { std::ofstream ofs(texFile, std::ios::binary | std::ios::trunc); if (!ofs) return errJson("Failed to write temporary TeX file"); ofs.write(texSource.data(), (std::streamsize)texSource.size()); }

    std::wstring outArg = usePrivate ? outDir.wstring() : (L".texline-cache/" + utf8ToWide(safeTag));
    std::wstring texArg = usePrivate ? texFile.wstring() : (outArg + L"/" + wBase + L".tex");
    // TeX parses backslashes as control sequences (e.g. \.gemini -> dot accent macro), so always use forward slashes
    std::replace(outArg.begin(), outArg.end(), L'\\', L'/');
    std::replace(texArg.begin(), texArg.end(), L'\\', L'/');
    std::vector<std::wstring> args = (eng == "latexmk")
        ? std::vector<std::wstring>{L"-norc", L"-no-shell-escape", L"-pdf", L"-synctex=1", L"-interaction=nonstopmode", L"-file-line-error", L"-outdir=" + outArg, texArg}
        : std::vector<std::wstring>{L"-no-shell-escape", L"-synctex=1", L"-interaction=nonstopmode", L"-file-line-error", L"-output-directory=" + outArg, texArg};

    auto t0 = std::chrono::steady_clock::now();
    Json proc = runProcessArgs(exe, args, baseDir.wstring(), "", 45000, texBuildEnvironment(exe, userDataDir));
    int64_t ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    fs::path pdfFile = outDir / (wBase + L".pdf");
    bool pdfOk = fs::is_regular_file(pdfFile, ec);
    Json res = Json::object();
    res["ok"] = proc.get("ok")->asBool() && pdfOk; res["exitCode"] = proc.get("exitCode")->asInt(-1);
    res["durationMs"] = (double)ms; res["pdfPath"] = pdfOk ? wideToUtf8(pdfFile.wstring()) : "";
    res["log"] = proc.get("stdout")->asString() + "\n" + proc.get("stderr")->asString();
    return res;
}

Json copyAssetToFigures(const std::wstring& docDir, const std::wstring& srcFile) {
    std::error_code ec; fs::path src(srcFile);
    if (!fs::is_regular_file(src, ec)) return errJson("Source asset file does not exist");
    auto sz = fs::file_size(src, ec);
    if (!ec && sz > 64ULL * 1024ULL * 1024ULL) return errJson("Single asset exceeds 64 MB limit");
    fs::path figDir = fs::path(docDir) / L"figures"; fs::create_directories(figDir, ec);
    std::wstring safeStem;
    for (wchar_t c : src.stem().wstring()) {
        if ((c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') || (c >= L'0' && c <= L'9') || c == L'-' || c == L'_' || c >= 0x4E00) safeStem.push_back(c);
        else if (c == L' ' || c == L'.') safeStem.push_back(L'_');
    }
    if (safeStem.empty()) safeStem = L"figure";
    std::wstring ext = src.extension().wstring();
    fs::path target = figDir / (safeStem + ext);
    if (!fs::equivalent(src, target, ec)) {
        for (int s = 1; fs::exists(target, ec); ++s) target = figDir / (safeStem + L"_" + std::to_wstring(s) + ext);
        fs::copy_file(src, target, fs::copy_options::none, ec);
        if (ec) return errJson("Failed copying asset to figures/");
    }
    Json res = Json::object(); res["ok"] = true;
    res["relPath"] = "figures/" + wideToUtf8(target.filename().wstring()); res["fullPath"] = wideToUtf8(target.wstring());
    return res;
}

bool decodeBase64Strict(const std::string& input, std::string& out, size_t maxBytes, bool allowEmpty) {
    static const int8_t T[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-2,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    };
    size_t start = 0;
    if (auto comma = input.find(','); comma != std::string::npos && comma < 64 && input.rfind("data:", 0) == 0) start = comma + 1;
    size_t rem = input.size() - start;
    if (rem == 0) { out.clear(); return allowEmpty; }
    if (rem > (maxBytes / 3ULL + 2ULL) * 4ULL + (maxBytes / 16ULL) + 1024ULL) return false;
    out.clear(); out.reserve(std::min<size_t>((rem * 3) / 4 + 4, maxBytes + 4));
    uint32_t q[4]{}; int qLen = 0, pad = 0; bool seenPad = false;
    for (size_t i = start; i < input.size(); ++i) {
        unsigned char c = (unsigned char)input[i];
        if (c == ' ' || c == '\r' || c == '\n' || c == '\t') continue;
        int8_t d = T[c];
        if (d == -2) {
            if (qLen < 2 || pad >= 2) return false;
            seenPad = true; ++pad; q[qLen++] = 0;
            if (qLen == 4) {
                size_t emit = (pad == 1) ? 2 : 1;
                if (out.size() + emit > maxBytes) return false;
                out.push_back((char)((q[0] << 2) | (q[1] >> 4)));
                if (emit == 2) out.push_back((char)(((q[1] & 0xF) << 4) | (q[2] >> 2)));
                qLen = 0;
            }
            continue;
        }
        if (d < 0 || seenPad) return false;
        q[qLen++] = (uint32_t)d;
        if (qLen == 4) {
            if (out.size() + 3 > maxBytes) return false;
            out.push_back((char)((q[0] << 2) | (q[1] >> 4)));
            out.push_back((char)(((q[1] & 0xF) << 4) | (q[2] >> 2)));
            out.push_back((char)(((q[2] & 0x3) << 6) | q[3]));
            qLen = 0;
        }
    }
    return qLen == 0 && (allowEmpty || !out.empty());
}

static std::string detectImageExtFromMagic(const std::string& b) {
    if (b.size() >= 8 && (unsigned char)b[0] == 0x89 && b.compare(1, 3, "PNG") == 0 && (unsigned char)b[4] == 0x0D && (unsigned char)b[5] == 0x0A && (unsigned char)b[6] == 0x1A && (unsigned char)b[7] == 0x0A) return "png";
    if (b.size() >= 3 && (unsigned char)b[0] == 0xFF && (unsigned char)b[1] == 0xD8 && (unsigned char)b[2] == 0xFF) return "jpg";
    if (b.size() >= 12 && b.compare(0, 4, "RIFF") == 0 && b.compare(8, 4, "WEBP") == 0) return "webp";
    return "";
}

Json saveClipboardImageToFigures(const std::wstring& docDir, const std::string& base64Data, const std::string&) {
    if (docDir.empty()) return errJson("Please save document before pasting image");
    std::string bytes;
    if (!decodeBase64Strict(base64Data, bytes, 32ULL * 1024ULL * 1024ULL)) return errJson("Invalid or oversized (>32MB) clipboard image");
    std::string ext = detectImageExtFromMagic(bytes);
    if (ext.empty()) return errJson("Unsupported image format (PNG, JPEG, or WebP required)");
    std::error_code ec;
    fs::path basePath = fs::weakly_canonical(fs::path(docDir), ec);
    if (ec || !fs::is_directory(basePath, ec)) return errJson("Invalid document directory");
    fs::path figDir = basePath / L"figures";
    if (fs::exists(figDir, ec) && isReparsePoint(figDir)) return errJson("Refusing to write into symlinked figures directory");
    fs::create_directories(figDir, ec);
    if (ec || isReparsePoint(figDir)) return errJson("Cannot create figures directory");

    SYSTEMTIME st{}; GetLocalTime(&st);
    wchar_t stamp[64]{}; swprintf(stamp, std::size(stamp), L"fig-%04d%02d%02d-%02d%02d%02d", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond);
    std::wstring wExt = L"." + utf8ToWide(ext);
    HANDLE hFile = INVALID_HANDLE_VALUE; fs::path target; DWORD pid = GetCurrentProcessId();
    for (int i = 0; i < 256; ++i) {
        target = figDir / (i == 0 ? (std::wstring(stamp) + wExt) : (std::wstring(stamp) + L"-" + std::to_wstring(pid) + L"-" + std::to_wstring(i) + wExt));
        hFile = CreateFileW(target.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (hFile != INVALID_HANDLE_VALUE || GetLastError() != ERROR_FILE_EXISTS) break;
    }
    if (hFile == INVALID_HANDLE_VALUE) return errJson("Cannot create destination image file");
    size_t off = 0; bool ok = true;
    while (off < bytes.size()) {
        DWORD wr = 0, ch = (DWORD)std::min<size_t>(bytes.size() - off, 1024 * 1024);
        if (!WriteFile(hFile, bytes.data() + off, ch, &wr, nullptr) || wr == 0) { ok = false; break; }
        off += wr;
    }
    if (ok) FlushFileBuffers(hFile);
    CloseHandle(hFile);
    if (!ok) { DeleteFileW(target.c_str()); return errJson("Failed writing image bytes"); }
    Json res = Json::object(); res["ok"] = true;
    res["relPath"] = "figures/" + wideToUtf8(target.filename().wstring());
    res["fullPath"] = wideToUtf8(target.wstring()); res["bytes"] = (double)bytes.size();
    return res;
}

Json listFigureFiles(const std::wstring& docDir) {
    Json arr = Json::array(); if (docDir.empty()) return arr;
    std::error_code ec; fs::path base = fs::weakly_canonical(fs::path(docDir), ec), figDir = base / L"figures";
    if (ec || !fs::is_directory(figDir, ec) || isReparsePoint(figDir)) return arr;
    auto isImg = [](const std::wstring& name) {
        size_t dot = name.rfind(L'.');
        if (dot == std::wstring::npos || dot + 1 >= name.size()) return false;
        std::wstring e = name.substr(dot);
        std::transform(e.begin(), e.end(), e.begin(), ::towlower);
        return e == L".png" || e == L".jpg" || e == L".jpeg" || e == L".pdf" || e == L".eps" || e == L".svg" || e == L".webp";
    };
    auto walk = [&](auto& self, const fs::path& cur, const std::wstring& relPrefix, int depth) -> void {
        if (depth > 3 || arr.arr.size() >= 500 || isReparsePoint(cur)) return;
        std::error_code lec;
        for (const auto& de : fs::directory_iterator(cur, lec)) {
            const fs::path ep = de.path();
            DWORD attr = GetFileAttributesW(ep.c_str());
            if (attr == INVALID_FILE_ATTRIBUTES || isRedirectingReparsePointAttrW(ep.wstring(), attr)) continue;
            std::wstring fname = ep.filename().wstring();
            std::wstring rel = relPrefix + L"/" + fname;
            if (attr & FILE_ATTRIBUTE_DIRECTORY) self(self, ep, rel, depth + 1);
            else if (isImg(fname)) arr.push(wideToUtf8(rel));
            if (arr.arr.size() >= 500) break;
        }
    };
    walk(walk, figDir, L"figures", 0);
    return arr;
}

static bool removeTreeNoReparse(const fs::path& dir, int depth) {
    if (depth > 16 || isReparsePoint(dir)) return false;
    std::error_code ec; bool ok = true;
    for (const auto& de : fs::directory_iterator(dir, ec)) {
        const fs::path p = de.path();
        if (isReparsePoint(p)) {
            DWORD a = GetFileAttributesW(p.c_str());
            if (!((a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY)) ? RemoveDirectoryW(p.c_str()) : DeleteFileW(p.c_str()))) ok = false;
            continue;
        }
        if (de.is_directory(ec)) { if (!removeTreeNoReparse(p, depth + 1)) ok = false; }
        else { SetFileAttributesW(p.c_str(), FILE_ATTRIBUTE_NORMAL); if (!DeleteFileW(p.c_str())) ok = false; }
    }
    if (ec || !RemoveDirectoryW(dir.c_str())) ok = false;
    return ok;
}

Json cleanTexCache(const std::wstring& docDir, const std::wstring& userDataDir) {
    Json res = errJson(""); res["removed"] = false;
    if (docDir.empty()) { res["error"] = "Document directory is empty"; return res; }
    std::error_code ec; fs::path base = fs::weakly_canonical(fs::path(docDir), ec);
    if (ec || !fs::is_directory(base, ec)) { res["error"] = "Invalid document directory"; return res; }
    bool anyRemoved = false;
    fs::path cache = base / L".texline-cache";
    BuildLease local(cache.wstring());
    std::optional<BuildLease> isolated;
    if (!userDataDir.empty()) isolated.emplace(resolveBuildCacheDirW(base.wstring(), userDataDir, true));
    if (!local || (isolated && !*isolated)) { res["error"] = "Build or cache cleanup in progress"; return res; }
    if (fs::exists(cache, ec)) {
        if (isReparsePoint(cache)) { res["error"] = "Refusing to remove symlink or junction cache directory"; return res; }
        fs::path canon = fs::weakly_canonical(cache, ec);
        if (ec || canon.filename() != L".texline-cache" || canon.parent_path() != base) { res["error"] = "Safety check rejected cache path"; return res; }
        if (!removeTreeNoReparse(cache, 0)) { res["error"] = "Failed removing cache directory (files may be in use)"; return res; }
        anyRemoved = true;
    }
    if (!userDataDir.empty()) {
        fs::path privCache(resolveBuildCacheDirW(base.wstring(), userDataDir, true));
        fs::path privRoot = fs::weakly_canonical(fs::path(userDataDir) / L"build-cache", ec);
        if (!ec && fs::exists(privCache, ec)) {
            if (isReparsePoint(privCache)) { res["error"] = "Refusing to remove symlinked private cache directory"; return res; }
            fs::path pc = fs::weakly_canonical(privCache, ec);
            if (!ec && pc.parent_path() == privRoot) {
                if (!removeTreeNoReparse(privCache, 0)) { res["error"] = "Failed removing private cache directory (files may be in use)"; return res; }
                anyRemoved = true;
            }
        }
    }
    res["ok"] = true; res["removed"] = anyRemoved; return res;
}

Json formatLatexDocument(const TexToolchain& tc, const std::wstring& workDir, const std::string& content, int indentWidth,
                         const std::wstring& userDataDir, bool isolateCache) {
    Json res = Json::object(); res["ok"] = false; res["available"] = false; res["usedExternal"] = false;
    std::wstring exe = findBinary(L"latexindent.exe", tc.binDir);
    if (exe.empty()) { res["error"] = "latexindent not found"; return res; }
    res["available"] = true; res["toolPath"] = wideToUtf8(exe);

    std::error_code ec; static std::atomic<uint64_t> seq{0};
    std::wstring tag = L"fmt-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(++seq);
    fs::path tmpDir, projDir;
    if (!workDir.empty()) {
        fs::path c = fs::weakly_canonical(fs::path(workDir), ec);
        if (!ec && fs::is_directory(c, ec) && !isReparsePoint(c)) {
            projDir = c;
            fs::path cd = (isolateCache && !userDataDir.empty())
                ? fs::path(resolveBuildCacheDirW(c.wstring(), userDataDir, true))
                : (c / L".texline-cache");
            if (!fs::exists(cd, ec) || !isReparsePoint(cd)) tmpDir = cd / tag;
        }
    }
    if (tmpDir.empty()) {
        wchar_t sysTmp[MAX_PATH * 2]{};
        if (!GetTempPathW((DWORD)std::size(sysTmp), sysTmp)) { res["error"] = "Cannot resolve temp directory"; return res; }
        tmpDir = fs::path(sysTmp) / (L"texline-" + tag);
    }
    fs::create_directories(tmpDir, ec);
    if (ec || isReparsePoint(tmpDir)) { res["error"] = "Cannot create isolated formatter directory"; return res; }
    struct Guard { fs::path d; ~Guard() { if (!d.empty()) removeTreeNoReparse(d, 0); } } guard{tmpDir};

    fs::path inF = tmpDir / L"input.tex", outF = tmpDir / L"output.tex", logF = tmpDir / L"indent.log";
    { std::ofstream ofs(inF, std::ios::binary | std::ios::trunc); ofs.write(content.data(), (std::streamsize)content.size()); ofs.flush(); if (!ofs.good()) { res["error"] = "Failed writing formatter input"; return res; } }

    std::vector<std::wstring> args = {L"-s", L"-g", logF.wstring()};
    fs::path yaml;
    if (!projDir.empty()) {
        for (const wchar_t* n : {L".latexindent.yaml", L"latexindent.yaml"}) {
            fs::path c = projDir / n; if (fs::is_regular_file(c, ec) && !isReparsePoint(c)) { yaml = c; break; }
        }
    }
    args.push_back(!yaml.empty() ? (L"-l=" + yaml.wstring()) : (L"-y=defaultIndent:'" + std::wstring((size_t)std::max(1, std::min(8, indentWidth)), L' ') + L"'"));
    args.push_back(L"-o"); args.push_back(outF.wstring()); args.push_back(inF.wstring());

    Json proc = runProcessArgs(exe, args, tmpDir.wstring(), "", 15000);
    if (!proc.get("ok") || !proc.get("ok")->asBool() || !fs::is_regular_file(outF, ec)) {
        res["error"] = proc.get("stderr") ? proc.get("stderr")->asString() : "latexindent failed"; return res;
    }
    std::string raw;
    if (!readAllBytes(outF, raw, 32ULL * 1024ULL * 1024ULL)) { res["error"] = "Failed reading formatted output"; return res; }
    std::string norm; norm.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); ++i) if (!(raw[i] == '\r' && i + 1 < raw.size() && raw[i + 1] == '\n')) norm.push_back(raw[i]);
    res["ok"] = true; res["usedExternal"] = true; res["formatted"] = std::move(norm);
    return res;
}

static bool isSafeGitRef(const std::string& ref) {
    if (ref.empty() || ref.size() > 128 || ref[0] == '-' || ref.find("..") != std::string::npos) return false;
    return std::all_of(ref.begin(), ref.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '/' || c == '~' || c == '^' || c == '-';
    });
}

static Json runLatexdiffPipeline(const TexToolchain& tc, const std::wstring& diffExe, const std::wstring& workDir,
                                 const std::wstring& oldFile, const std::wstring& newFile, const std::vector<std::wstring>& extraFlags,
                                 const std::string& runTag, const std::string& baseName, const std::string& engine, bool tryFlatten,
                                 const std::wstring& userDataDir = L"", bool isolateCache = false, bool en = false) {
    auto t0 = std::chrono::steady_clock::now();
    auto invokeDiff = [&](bool flatten) {
        std::vector<std::wstring> args = {L"--encoding=utf8"};
        if (flatten) args.push_back(L"--flatten");
        args.insert(args.end(), extraFlags.begin(), extraFlags.end());
        args.push_back(oldFile); args.push_back(newFile);
        return runProcessArgs(diffExe, args, workDir, "", 45000);
    };
    Json proc; std::string diffTex;
    if (tryFlatten) { proc = invokeDiff(true); diffTex = proc.get("stdout") ? proc.get("stdout")->asString() : ""; }
    if (!proc.get("ok") || !proc.get("ok")->asBool() || diffTex.find("\\begin{document}") == std::string::npos) {
        proc = invokeDiff(false); diffTex = proc.get("stdout") ? proc.get("stdout")->asString() : "";
    }
    if (!proc.get("ok") || !proc.get("ok")->asBool() || diffTex.find("\\begin{document}") == std::string::npos || diffTex.find("\\end{document}") == std::string::npos) {
        return errJson("latexdiff failed: " + (proc.get("stderr") ? proc.get("stderr")->asString() : ""));
    }
    std::string eng = engine;
    if (eng.empty() || eng == "auto") {
        bool cjk = diffTex.find("ctex") != std::string::npos || diffTex.find("xeCJK") != std::string::npos || diffTex.find("fontspec") != std::string::npos;
        eng = cjk ? "xelatex" : "pdflatex";
    }
    Json c1 = compileTempTexToPdf(tc, workDir, diffTex, eng, runTag, baseName, userDataDir, isolateCache);
    std::string log1 = c1.get("log") ? c1.get("log")->asString() : "";
    if (c1.get("ok")->asBool() && (log1.find("Rerun") != std::string::npos || log1.find("rerun") != std::string::npos)) {
        c1 = compileTempTexToPdf(tc, workDir, diffTex, eng, runTag, baseName, userDataDir, isolateCache);
    }
    int64_t ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    Json res = Json::object();
    res["ok"] = c1.get("ok")->asBool();
    res["pdfPath"] = c1.get("pdfPath") ? c1.get("pdfPath")->asString() : "";
    res["engine"] = eng; res["durationMs"] = (double)ms;
    res["log"] = c1.get("log") ? c1.get("log")->asString() : "";
    if (!res["ok"].asBool()) res["error"] = c1.get("error") ? c1.get("error")->asString() : (en ? "Diff build failed — check compile log" : "修订稿编译失败，请查看编译日志");
    return res;
}

Json runLatexDiffBuild(const TexToolchain& tc, const std::wstring& workDir, const std::wstring& newPath,
                       const std::wstring& oldPath, const std::string& gitRef, const std::string& engine,
                       const std::wstring& userDataDir, bool isolateCache, bool en) {
    std::wstring diffExe = findBinary(L"latexdiff.exe", tc.binDir);
    if (diffExe.empty()) return errJson(en ? "latexdiff.exe not found" : "未找到 latexdiff.exe");
    if (newPath.empty()) return errJson(en ? "Save the current file first" : "当前文件尚未保存");
    std::error_code ec;
    fs::path wDir = workDir.empty() ? fs::path(newPath).parent_path() : fs::path(workDir);
    bool usePrivate = isolateCache && !userDataDir.empty();
    fs::path cacheRoot = usePrivate ? fs::path(resolveBuildCacheDirW(wDir.wstring(), userDataDir, true)) : (wDir / L".texline-cache");
    if (fs::exists(cacheRoot, ec) && isReparsePoint(cacheRoot)) return errJson(en ? "Cache directory security check failed" : "缓存目录安全校验未通过");
    static std::atomic<uint32_t> diffSeq{0};
    std::string runTag = "latexdiff-" + std::to_string(GetTickCount64()) + "-" + std::to_string(++diffSeq);
    fs::path diffDir = cacheRoot / utf8ToWide(runTag); fs::create_directories(diffDir, ec);
    if (ec || isReparsePoint(diffDir)) return errJson(en ? "Failed to create temporary diff directory" : "无法创建修订临时目录");

    fs::path resolvedOld;
    if (!gitRef.empty()) {
        if (!isSafeGitRef(gitRef)) return errJson(en ? "Invalid Git reference" : "非法的 Git 引用名称");
        Json rootP = runProcessArgs(L"git.exe", {L"-c", L"core.hooksPath=NUL", L"-c", L"core.fsmonitor=false", L"rev-parse", L"--show-toplevel"}, wDir.wstring(), "", 8000);
        if (!rootP.get("ok") || !rootP.get("ok")->asBool()) return errJson(en ? "Not a Git repository" : "当前目录不是 Git 仓库");
        std::string gStr = rootP.get("stdout")->asString();
        while (!gStr.empty() && (gStr.back() == '\r' || gStr.back() == '\n' || gStr.back() == ' ')) gStr.pop_back();
        fs::path gitRoot = fs::weakly_canonical(utf8ToWide(gStr), ec), rel = fs::relative(fs::weakly_canonical(fs::path(newPath), ec), gitRoot, ec);
        if (ec || rel.empty()) return errJson(en ? "Could not resolve file path in Git repository" : "无法定位文档在 Git 仓库中的相对路径");
        std::wstring relW = rel.wstring(); std::replace(relW.begin(), relW.end(), L'\\', L'/');
        Json showP = runProcessArgs(L"git.exe", {L"-c", L"core.hooksPath=NUL", L"-c", L"core.fsmonitor=false", L"show", utf8ToWide(gitRef) + L":" + relW}, gitRoot.wstring(), "", 15000);
        if (!showP.get("ok") || !showP.get("ok")->asBool()) return errJson((en ? "Failed reading Git revision: " : "读取 Git 历史版本失败：") + (showP.get("stderr") ? showP.get("stderr")->asString() : ""));
        resolvedOld = diffDir / L"old_snapshot.tex";
        const std::string& bytes = showP.get("stdout")->asString();
        std::ofstream ofs(resolvedOld, std::ios::binary | std::ios::trunc); ofs.write(bytes.data(), (std::streamsize)bytes.size()); ofs.flush();
        if (!ofs.good()) return errJson(en ? "Failed writing historical snapshot" : "写入历史快照失败");
    } else {
        resolvedOld = fs::path(oldPath);
        if (oldPath.empty() || !fs::is_regular_file(resolvedOld, ec)) return errJson(en ? "Selected baseline .tex file does not exist" : "指定的旧版 .tex 文件不存在");
    }
    Json res = runLatexdiffPipeline(tc, diffExe, wDir.wstring(), resolvedOld.wstring(), newPath, {}, runTag, "revision_diff", engine, gitRef.empty(), userDataDir, usePrivate, en);
    std::string texOut = wideToUtf8((diffDir / L"revision_diff.tex").wstring());
    res["texPath"] = texOut; res["diffTexPath"] = texOut;
    return res;
}

Json showPickImagesDialog(HWND owner, bool en) {
    Json arr = Json::array(); IFileOpenDialog* dlg = nullptr;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg)))) return arr;
    DWORD opts = 0; dlg->GetOptions(&opts); dlg->SetOptions(opts | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST);
    COMDLG_FILTERSPEC filters[] = {{L"Images & PDF (*.png;*.jpg;*.jpeg;*.pdf;*.svg;*.webp;*.eps)", L"*.png;*.jpg;*.jpeg;*.pdf;*.svg;*.webp;*.eps"}, {L"All Files (*.*)", L"*.*"}};
    dlg->SetFileTypes(2, filters); dlg->SetTitle(en ? L"Select Images" : L"选择图片文件");
    if (SUCCEEDED(dlg->Show(owner))) {
        IShellItemArray* items = nullptr;
        if (SUCCEEDED(dlg->GetResults(&items)) && items) {
            DWORD count = 0; items->GetCount(&count);
            for (DWORD i = 0; i < count; ++i) {
                IShellItem* it = nullptr;
                if (SUCCEEDED(items->GetItemAt(i, &it)) && it) {
                    PWSTR p = nullptr;
                    if (SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) { arr.push(wideToUtf8(p)); CoTaskMemFree(p); }
                    it->Release();
                }
            }
            items->Release();
        }
    }
    dlg->Release(); return arr;
}

Json showPickFolderDialog(HWND owner, const std::wstring& title, bool en) {
    Json res = Json::object(); res["path"] = ""; IFileOpenDialog* dlg = nullptr;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg)))) return res;
    DWORD opts = 0; dlg->GetOptions(&opts); dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_PATHMUSTEXIST);
    dlg->SetTitle(title.empty() ? (en ? L"Select Folder" : L"选择文件夹") : title.c_str());
    if (SUCCEEDED(dlg->Show(owner))) {
        IShellItem* it = nullptr;
        if (SUCCEEDED(dlg->GetResult(&it)) && it) {
            PWSTR p = nullptr;
            if (SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) { res["path"] = wideToUtf8(p); CoTaskMemFree(p); }
            it->Release();
        }
    }
    dlg->Release(); return res;
}

Json projectCreateFile(const std::wstring& path, const std::string& content) {
    std::error_code ec; fs::path p(path);
    fs::create_directories(p.parent_path(), ec);
    if (!hasNoReparseInAncestors(p.parent_path()) || (fs::exists(p, ec) && isReparsePoint(p))) {
        return errJson("Refused creating file through symlink or junction");
    }
    HANDLE h = CreateFileW(p.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) {
        DWORD le = GetLastError();
        return errJson((le == ERROR_FILE_EXISTS || le == ERROR_ALREADY_EXISTS) ? "Target file already exists" : "Cannot create file");
    }
    size_t off = 0; bool ok = true;
    while (off < content.size()) {
        DWORD wr = 0, ch = (DWORD)std::min<size_t>(content.size() - off, 65536);
        if (!WriteFile(h, content.data() + off, ch, &wr, nullptr) || wr == 0) { ok = false; break; }
        off += wr;
    }
    if (ok && !FlushFileBuffers(h)) ok = false;
    CloseHandle(h);
    if (!ok) { DeleteFileW(p.c_str()); return errJson("Failed writing new file"); }
    Json res = Json::object(); res["ok"] = true; res["path"] = wideToUtf8(p.wstring()); return res;
}

Json projectRenameMove(const std::wstring& oldPath, const std::wstring& newPath) {
    std::error_code ec; fs::path src(oldPath), dst(newPath);
    if (!fs::exists(src, ec)) return errJson("Source does not exist");
    if (fs::exists(dst, ec)) return errJson("Destination already exists");
    fs::create_directories(dst.parent_path(), ec); fs::rename(src, dst, ec);
    if (ec) return errJson(ec.message());
    Json res = Json::object(); res["ok"] = true; res["path"] = wideToUtf8(dst.wstring()); return res;
}

Json projectCopyFile(const std::wstring& srcPath, const std::wstring& dstPath) {
    std::error_code ec; fs::path src(srcPath), dst(dstPath);
    if (!fs::is_regular_file(src, ec) || isReparsePoint(src) || !hasNoReparseInAncestors(src.parent_path())) return errJson("Source file does not exist or traverses a symlink");
    if (fs::exists(dst, ec)) return errJson("Destination already exists");
    fs::create_directories(dst.parent_path(), ec);
    if (!hasNoReparseInAncestors(dst.parent_path())) return errJson("Destination traverses a symlink or junction");
    fs::copy_file(src, dst, fs::copy_options::none, ec);
    if (ec) return errJson(ec.message());
    Json res = Json::object(); res["ok"] = true; res["path"] = wideToUtf8(dst.wstring()); return res;
}

Json projectDeleteFile(const std::wstring& path) {
    std::error_code ec; fs::path p(path);
    if (!fs::exists(p, ec)) return errJson("File not found");
    fs::remove(p, ec);
    if (ec) return errJson(ec.message());
    Json res = Json::object(); res["ok"] = true; return res;
}

Json copyExportFile(const std::wstring& srcPath, const std::wstring& dstPath, bool allowOverwrite) {
    std::error_code ec; fs::path src(srcPath), dst(dstPath);
    if (!fs::is_regular_file(src, ec) || isReparsePoint(src) || !hasNoReparseInAncestors(src.parent_path())) return errJson("Source export file missing or unsafe");
    if (!allowOverwrite && fs::exists(dst, ec)) { Json r = errJson("Destination file already exists"); r["exists"] = true; return r; }
    fs::create_directories(dst.parent_path(), ec);
    if (!hasNoReparseInAncestors(dst.parent_path()) || (fs::exists(dst, ec) && isReparsePoint(dst))) return errJson("Destination traverses a symlink or junction");
    static std::atomic<uint64_t> expSeq{0};
    fs::path tmp = dst; tmp += L".texline." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++expSeq) + L".tmp";
    if (!CopyFileW(src.c_str(), tmp.c_str(), TRUE)) return errJson("Failed writing temporary export");
    DWORD mvFlags = allowOverwrite ? (MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) : MOVEFILE_WRITE_THROUGH;
    if (!MoveFileExW(tmp.c_str(), dst.c_str(), mvFlags)) {
        DWORD le = GetLastError(); DeleteFileW(tmp.c_str());
        if (!allowOverwrite && (le == ERROR_ALREADY_EXISTS || le == ERROR_FILE_EXISTS)) { Json r = errJson("Destination file already exists"); r["exists"] = true; return r; }
        return errJson("Failed finalizing exported file");
    }
    Json res = Json::object(); res["ok"] = true; res["path"] = wideToUtf8(dst.wstring()); return res;
}

static std::wstring normalizeDirForMatch(const std::wstring& p) {
    if (p.empty()) return {};
    std::error_code ec;
    fs::path cp = fs::weakly_canonical(fs::path(p), ec);
    std::wstring s = (ec ? fs::path(p).lexically_normal() : cp).wstring();
    std::replace(s.begin(), s.end(), L'/', L'\\');
    std::transform(s.begin(), s.end(), s.begin(), ::towlower);
    while (s.size() > 3 && s.back() == L'\\') s.pop_back();
    return s;
}

static bool isPathUnderDir(const std::wstring& normPath, const std::wstring& normRoot) {
    if (normRoot.empty() || normPath.size() < normRoot.size()) return false;
    if (normPath.rfind(normRoot, 0) != 0) return false;
    return normPath.size() == normRoot.size() || normPath[normRoot.size()] == L'\\' || normRoot.back() == L'\\';
}

static std::wstring getEnvWide(const wchar_t* name) {
    wchar_t buf[32768];
    DWORD n = GetEnvironmentVariableW(name, buf, (DWORD)std::size(buf));
    return (n > 0 && n < std::size(buf)) ? std::wstring(buf, n) : std::wstring();
}

Json detectSyncFolderInfo(const std::wstring& path, const std::vector<std::wstring>& customDirs) {
    Json res = Json::object();
    res["isDropbox"] = false; res["isSync"] = false; res["provider"] = ""; res["rootDir"] = "";
    if (path.empty()) return res;
    std::wstring normP = normalizeDirForMatch(path);

    // 1. Manual user-marked custom sync roots
    for (const auto& cd : customDirs) {
        std::wstring nr = normalizeDirForMatch(cd);
        if (!nr.empty() && isPathUnderDir(normP, nr)) {
            res["isDropbox"] = true; res["isSync"] = true; res["provider"] = "custom"; res["rootDir"] = wideToUtf8(cd);
            return res;
        }
    }

    // 2. Real Dropbox desktop config (%LOCALAPPDATA%\Dropbox\info.json and %APPDATA%\Dropbox\info.json)
    // Stat-validated cache avoids re-opening and re-parsing info.json on every compile/save hot path.
    struct DropboxInfoCache {
        std::mutex mu;
        struct Slot {
            std::wstring path;
            bool exists = false;
            uint64_t mtime = 0, size = 0;
            std::vector<std::pair<std::wstring, std::string>> roots; // (normalized root, utf8 raw root)
        } slots[2];
    };
    static DropboxInfoCache s_dbCache;
    static const wchar_t* kDbEnvNames[2] = {L"LOCALAPPDATA", L"APPDATA"};
    for (int idx = 0; idx < 2; ++idx) {
        std::wstring base = getEnvWide(kDbEnvNames[idx]);
        if (base.empty()) continue;
        fs::path infoP = fs::path(base) / L"Dropbox" / L"info.json";
        std::wstring infoW = infoP.wstring();
        WIN32_FILE_ATTRIBUTE_DATA fad{};
        bool existsNow = GetFileAttributesExW(infoW.c_str(), GetFileExInfoStandard, &fad) != FALSE &&
                         (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 &&
                         !isRedirectingReparsePointAttrW(infoW, fad.dwFileAttributes);
        uint64_t mt = existsNow ? ((uint64_t(fad.ftLastWriteTime.dwHighDateTime) << 32) | fad.ftLastWriteTime.dwLowDateTime) : 0;
        uint64_t sz = existsNow ? ((uint64_t(fad.nFileSizeHigh) << 32) | fad.nFileSizeLow) : 0;
        std::vector<std::pair<std::wstring, std::string>> roots;
        bool needReload = false;
        {
            std::lock_guard<std::mutex> lk(s_dbCache.mu);
            auto& sl = s_dbCache.slots[idx];
            if (sl.path == infoW && sl.exists == existsNow && sl.mtime == mt && sl.size == sz) {
                roots = sl.roots;
            } else {
                needReload = true;
            }
        }
        if (needReload) {
            if (existsNow && sz <= 256 * 1024) {
                std::string raw;
                Json parsed;
                if (readAllBytes(infoP, raw, 256 * 1024) && Json::parse(raw, parsed) && parsed.type == Json::Object) {
                    for (const char* acct : {"personal", "business"}) {
                        const Json* obj = parsed.get(acct);
                        const Json* pNode = (obj && obj->type == Json::Object) ? obj->get("path") : nullptr;
                        if (pNode && pNode->type == Json::String && !pNode->str.empty()) {
                            std::wstring nr = normalizeDirForMatch(utf8ToWide(pNode->str));
                            if (!nr.empty()) roots.emplace_back(std::move(nr), pNode->str);
                        }
                    }
                }
            }
            std::lock_guard<std::mutex> lk(s_dbCache.mu);
            auto& sl = s_dbCache.slots[idx];
            sl.path = infoW; sl.exists = existsNow; sl.mtime = mt; sl.size = sz; sl.roots = roots;
        }
        for (const auto& rt : roots) {
            if (isPathUnderDir(normP, rt.first)) {
                res["isDropbox"] = true; res["isSync"] = true; res["provider"] = "dropbox"; res["rootDir"] = rt.second;
                return res;
            }
        }
    }

    // 3. OneDrive Windows environment roots
    for (const wchar_t* envName : {L"OneDriveCommercial", L"OneDriveConsumer", L"OneDrive"}) {
        std::wstring od = getEnvWide(envName);
        std::wstring nr = normalizeDirForMatch(od);
        if (!nr.empty() && isPathUnderDir(normP, nr)) {
            res["isDropbox"] = true; res["isSync"] = true; res["provider"] = "onedrive"; res["rootDir"] = wideToUtf8(od);
            return res;
        }
    }

    // 4. Normalized path-segment cloud markers (exact directory segment matching)
    struct Marker { const wchar_t* seg; const char* prov; bool prefix; };
    static const Marker kMarkers[] = {
        {L"dropbox", "dropbox", false},
        {L"onedrive", "onedrive", false},
        {L"onedrive - ", "onedrive", true},
        {L"icloud drive", "icloud", false},
        {L"iclouddrive", "icloud", false},
        {L"google drive", "gdrive", false},
        {L"my drive", "gdrive", false},
        {L"nutstore", "nutstore", false},
        {L"\x575a\x679c\x4e91", "nutstore", false},
        {L"box", "box", false},
        {L"syncthing", "syncthing", false},
    };
    fs::path cur;
    for (const auto& part : fs::path(normP)) {
        cur /= part;
        std::wstring seg = part.wstring();
        for (const auto& mk : kMarkers) {
            bool hit = mk.prefix ? (seg.rfind(mk.seg, 0) == 0) : (seg == mk.seg);
            if (hit) {
                res["isDropbox"] = true; res["isSync"] = true; res["provider"] = mk.prov; res["rootDir"] = wideToUtf8(cur.wstring());
                return res;
            }
        }
    }
    return res;
}

bool isDropboxPath(const std::wstring& path) {
    Json info = detectSyncFolderInfo(path, {});
    return info.get("isSync") && info.get("isSync")->asBool();
}

bool isConflictCopyForStem(const std::wstring& candidateName, const std::wstring& stem, const std::wstring& ext) {
    if (candidateName.empty() || stem.empty()) return false;
    std::wstring low = candidateName, lowStem = stem, lowExt = ext;
    std::transform(low.begin(), low.end(), low.begin(), ::towlower);
    std::transform(lowStem.begin(), lowStem.end(), lowStem.begin(), ::towlower);
    std::transform(lowExt.begin(), lowExt.end(), lowExt.begin(), ::towlower);
    if (!lowExt.empty()) {
        if (low.size() <= lowExt.size() || low.compare(low.size() - lowExt.size(), lowExt.size(), lowExt) != 0) return false;
        low.erase(low.size() - lowExt.size());
    }
    if (low.size() <= lowStem.size() || low.rfind(lowStem, 0) != 0) return false;
    std::wstring tail = low.substr(lowStem.size());
    // Syncthing standard format: <stem>.sync-conflict-YYYYMMDD-HHMMSS-<device><ext>
    if (tail.rfind(L".sync-conflict-", 0) == 0) return true;
    wchar_t nextCh = tail[0];
    if (nextCh != L' ' && nextCh != L'(' && nextCh != L'-' && nextCh != L'_') return false;
    static const wchar_t* kTags[] = {
        L"conflicted copy",
        L"\x51b2\x7a81\x526f\x672c",
        L"sync-conflict-",
        L"sync conflict",
        L"conflict copy",
    };
    for (const wchar_t* tag : kTags) {
        if (tail.find(tag) != std::wstring::npos) return true;
    }
    return false;
}

Json listConflictCopies(const std::wstring& texPath) {
    Json res = Json::object(); res["ok"] = true; Json arr = Json::array();
    if (texPath.empty()) { res["files"] = std::move(arr); return res; }
    std::error_code ec;
    fs::path fp(texPath), dir = fp.parent_path();
    std::wstring stem = fp.stem().wstring(), ext = fp.extension().wstring();
    if (dir.empty() || stem.empty() || !fs::is_directory(dir, ec) || isReparsePoint(dir)) {
        res["files"] = std::move(arr); return res;
    }
    for (const auto& entry : fs::directory_iterator(dir, fs::directory_options::skip_permission_denied, ec)) {
        if (ec) break;
        if (!entry.is_regular_file(ec) || isReparsePoint(entry.path())) continue;
        std::wstring name = entry.path().filename().wstring();
        if (!isConflictCopyForStem(name, stem, ext)) continue;
        WIN32_FILE_ATTRIBUTE_DATA fad{};
        double mtimeMs = 0, sz = 0;
        if (GetFileAttributesExW(entry.path().c_str(), GetFileExInfoStandard, &fad)) {
            ULARGE_INTEGER ft{{fad.ftLastWriteTime.dwLowDateTime, fad.ftLastWriteTime.dwHighDateTime}}, fsz{{fad.nFileSizeLow, fad.nFileSizeHigh}};
            mtimeMs = (double)((int64_t)((ft.QuadPart - 116444736000000000ULL) / 10000ULL));
            sz = (double)fsz.QuadPart;
        }
        Json it = Json::object();
        it["name"] = wideToUtf8(name);
        it["path"] = wideToUtf8(entry.path().wstring());
        it["mtimeMs"] = mtimeMs;
        it["size"] = sz;
        arr.push(std::move(it));
        if (arr.arr.size() >= 16) break;
    }
    res["files"] = std::move(arr);
    return res;
}

Json archiveConflictCopy(const std::wstring& conflictPath, const std::wstring& workDir, const std::wstring& userDataDir,
                         const std::wstring& activeTexPath, const std::string& expectedSha256) {
    if (conflictPath.empty() || workDir.empty()) return errJson("Missing conflict copy path");
    std::error_code ec;
    fs::path cp(conflictPath), wd(workDir);
    if (!fs::is_regular_file(cp, ec) || isReparsePoint(cp) || !fs::is_directory(wd, ec) || isReparsePoint(wd)) {
        return errJson("Conflict copy is not a regular file");
    }
    fs::path cpCanon = fs::weakly_canonical(cp, ec), wdCanon = fs::weakly_canonical(wd, ec);
    if (ec || cpCanon.parent_path() != wdCanon) return errJson("Conflict copy must reside in document directory");
    if (!activeTexPath.empty()) {
        fs::path ap(activeTexPath);
        if (!isConflictCopyForStem(cpCanon.filename().wstring(), ap.stem().wstring(), ap.extension().wstring())) {
            return errJson("Conflict copy does not match active document stem");
        }
    } else {
        std::wstring lowName = cpCanon.filename().wstring();
        std::transform(lowName.begin(), lowName.end(), lowName.begin(), ::towlower);
        bool looksConflict = lowName.find(L"conflicted copy") != std::wstring::npos ||
                             lowName.find(L"\x51b2\x7a81\x526f\x672c") != std::wstring::npos ||
                             lowName.find(L".sync-conflict-") != std::wstring::npos ||
                             lowName.find(L"sync conflict") != std::wstring::npos ||
                             lowName.find(L"conflict copy") != std::wstring::npos;
        if (!looksConflict) return errJson("Refused archiving non-conflict file");
    }

    // Read verified bytes from the conflict copy first so archive + delete never lose an unseen sync update
    std::string rawBytes;
    if (!readAllBytes(cpCanon, rawBytes, 32ULL * 1024ULL * 1024ULL)) {
        return errJson("Failed reading conflict copy before archiving");
    }
    std::string preSha = sha256Hex(rawBytes);
    if (!expectedSha256.empty() && preSha != expectedSha256) {
        return errJson("Conflict copy changed since review; reopen merge before removing");
    }

    // Store archived conflicts in durable sync-history (never deleted by Clean Cache)
    fs::path histRoot(resolveSyncHistoryDirW(wdCanon.wstring(), userDataDir));
    fs::path archDir = histRoot / L"archived-conflicts";
    if (!hasNoReparseInAncestors(histRoot) || (fs::exists(archDir, ec) && isReparsePoint(archDir))) {
        return errJson("Unsafe conflict archive directory");
    }
    fs::create_directories(archDir, ec);
    if (ec || isReparsePoint(archDir)) return errJson("Cannot create conflict archive directory");
    fs::path dst = archDir / (std::to_wstring(GetTickCount64()) + L"_" + cpCanon.filename().wstring());
    std::string wrErr;
    if (!writeBytesAtomicUnique(dst, rawBytes, wrErr)) {
        return errJson("Failed archiving conflict copy: " + wrErr);
    }
    // Re-verify conflict file wasn't modified between read and delete
    std::string checkBytes;
    if (!readAllBytes(cpCanon, checkBytes, 32ULL * 1024ULL * 1024ULL) || sha256Hex(checkBytes) != preSha) {
        return errJson("Conflict copy updated concurrently; archived backup preserved without deleting source");
    }
    if (!DeleteFileW(cpCanon.c_str())) {
        return errJson("Archived backup created, but failed deleting conflict copy");
    }
    Json res = Json::object();
    res["ok"] = true;
    res["archivedPath"] = wideToUtf8(dst.wstring());
    return res;
}

Json publishLocalPdfToSyncDir(const std::wstring& localPdfPath, const std::wstring& rootTexPath, const std::wstring& userDataDir,
                              bool includeSynctex, bool isolateCache) {
    if (localPdfPath.empty() || rootTexPath.empty()) return errJson("No compiled PDF available to publish");
    std::error_code ec;
    fs::path lp(localPdfPath), rt(rootTexPath);
    if (!fs::is_regular_file(lp, ec) || isReparsePoint(lp)) return errJson("Compiled local PDF does not exist");
    if (!fs::is_regular_file(rt, ec) || isReparsePoint(rt)) return errJson("Root .tex file does not exist");
    std::wstring lpExt = lp.extension().wstring(), rtExt = rt.extension().wstring();
    std::transform(lpExt.begin(), lpExt.end(), lpExt.begin(), ::towlower);
    std::transform(rtExt.begin(), rtExt.end(), rtExt.begin(), ::towlower);
    if (lpExt != L".pdf" || rtExt != L".tex") return errJson("Invalid publish source or target extension");

    fs::path workDir = rt.parent_path();
    std::wstring stem = rt.stem().wstring();
    fs::path targetPdf = workDir / (stem + L".pdf");
    if (fs::exists(targetPdf, ec) && isReparsePoint(targetPdf)) return errJson("Refused overwriting symlinked target PDF");
    std::string cpErr;
    if (!copyFileAtomicWithRetry(lp.wstring(), targetPdf.wstring(), &cpErr)) {
        return errJson(cpErr.empty() ? "Failed publishing PDF to sync folder" : cpErr);
    }
    bool copiedSync = false;
    if (includeSynctex) {
        fs::path srcSync = lp.parent_path() / (lp.stem().wstring() + L".synctex.gz");
        fs::path dstSync = workDir / (stem + L".synctex.gz");
        if (fs::is_regular_file(srcSync, ec) && !isReparsePoint(srcSync)) {
            copiedSync = copyFileAtomicWithRetry(srcSync.wstring(), dstSync.wstring());
        }
    }

    // Store durable last-published snapshot outside disposable build-cache; prefer build-time source snapshot
    fs::path cacheDir(resolveBuildCacheDirW(workDir.wstring(), userDataDir, isolateCache));
    fs::path builtSrc = cacheDir / (stem + L".built-source.tex");
    fs::path snapSource = (fs::is_regular_file(builtSrc, ec) && !isReparsePoint(builtSrc)) ? builtSrc : rt;
    fs::path histDir(resolveSyncHistoryDirW(workDir.wstring(), userDataDir));
    fs::path snapDir = histDir / L"last-published";
    bool snapshotOk = false;
    double nowMs = (double)std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    std::string texSha, pdfSha;
    fs::path snapTex = snapDir / (stem + L".tex");
    if (hasNoReparseInAncestors(histDir) && (!fs::exists(snapDir, ec) || !isReparsePoint(snapDir))) {
        fs::create_directories(snapDir, ec);
        std::string texBytes, pdfBytes, wrErr;
        if (readAllBytes(snapSource, texBytes, 32ULL * 1024ULL * 1024ULL)) {
            texSha = sha256Hex(texBytes);
            if (readAllBytes(targetPdf, pdfBytes, 128ULL * 1024ULL * 1024ULL)) pdfSha = sha256Hex(pdfBytes);
            bool texWrote = writeBytesAtomicUnique(snapTex, texBytes, wrErr);
            Json meta = Json::object();
            meta["publishedAt"] = nowMs;
            meta["rootPath"] = wideToUtf8(rt.wstring());
            meta["texSha256"] = texSha;
            meta["pdfSha256"] = pdfSha;
            bool metaWrote = writeBytesAtomicUnique(snapDir / (stem + L".meta.json"), meta.dump(), wrErr);
            snapshotOk = texWrote && metaWrote;
        }
    }

    Json res = Json::object();
    res["ok"] = true;
    res["syncPdfPath"] = wideToUtf8(targetPdf.wstring());
    res["synctexCopied"] = copiedSync;
    res["snapshotOk"] = snapshotOk;
    res["snapshotPath"] = snapshotOk ? wideToUtf8(snapTex.wstring()) : "";
    res["publishedAt"] = nowMs;
    res["texSha256"] = texSha;
    return res;
}

Json getLastPublishedSnapshot(const std::wstring& rootTexPath, const std::wstring& userDataDir, bool isolateCache) {
    Json res = Json::object(); res["exists"] = false; res["snapshotPath"] = ""; res["publishedAt"] = 0.0; res["texSha256"] = "";
    if (rootTexPath.empty()) return res;
    std::error_code ec;
    fs::path rt(rootTexPath), workDir = rt.parent_path();
    std::wstring stem = rt.stem().wstring();
    auto checkDir = [&](const fs::path& baseDir) -> bool {
        fs::path snapTex = baseDir / L"last-published" / (stem + L".tex");
        if (!fs::is_regular_file(snapTex, ec) || isReparsePoint(snapTex)) return false;
        res["exists"] = true;
        res["snapshotPath"] = wideToUtf8(snapTex.wstring());
        std::string rawMeta;
        if (readAllBytes(baseDir / L"last-published" / (stem + L".meta.json"), rawMeta, 64 * 1024)) {
            Json meta;
            if (Json::parse(rawMeta, meta) && meta.type == Json::Object) {
                if (meta.get("publishedAt")) res["publishedAt"] = meta.get("publishedAt")->asNumber(0.0);
                if (meta.get("texSha256")) res["texSha256"] = meta.get("texSha256")->asString();
            }
        }
        return true;
    };
    if (checkDir(fs::path(resolveSyncHistoryDirW(workDir.wstring(), userDataDir)))) return res;
    if (isolateCache && !userDataDir.empty()) {
        if (checkDir(fs::path(resolveBuildCacheDirW(workDir.wstring(), userDataDir, true)))) return res;
    }
    checkDir(workDir / L".texline-cache");
    return res;
}

static bool isSafeSshHost(const std::string& host) {
    if (host.empty() || host.size() > 253 || host[0] == '-') return false;
    return std::all_of(host.begin(), host.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
               c == '.' || c == '_' || c == '-' || c == '@' || c == ':' || c == '[' || c == ']';
    });
}

static bool isSafeRemoteRoot(const std::string& r) {
    if (r.empty() || r.size() > 512) return false;
    for (unsigned char c : r) {
        if (c < 0x20 || c == 0x7F || c == '`' || c == '$' || c == ';' || c == '|' || c == '&' || c == '>' || c == '<') return false;
    }
    return true;
}

static bool isSafeRemoteEngine(const std::string& e) {
    return e == "xelatex" || e == "pdflatex" || e == "lualatex" || e == "latexmk";
}

static std::string posixSingleQuote(const std::string& s) {
    std::string out = "'";
    for (char c : s) {
        if (c == '\'') out += "'\\''";
        else out.push_back(c);
    }
    out.push_back('\'');
    return out;
}

static std::string remoteDirExpr(const std::string& remoteRoot) {
    if (remoteRoot == "~") return "\"$HOME\"";
    if (remoteRoot.rfind("~/", 0) == 0) return "\"$HOME\"/" + posixSingleQuote(remoteRoot.substr(2));
    std::string safe = remoteRoot;
    if (!safe.empty() && safe[0] == '-') safe = "./" + safe;
    return posixSingleQuote(safe);
}

static std::wstring findTrustedSshExe() {
    std::error_code ec;
    std::wstring sysRoot = getEnvWide(L"SystemRoot");
    if (!sysRoot.empty()) {
        fs::path winSsh = fs::path(sysRoot) / L"System32" / L"OpenSSH" / L"ssh.exe";
        if (fs::is_regular_file(winSsh, ec) && !isReparsePoint(winSsh)) return winSsh.wstring();
    }
    // Search PATH explicitly without searching current working directory
    std::wstring pathEnv = getEnvWide(L"PATH");
    size_t start = 0;
    while (start <= pathEnv.size()) {
        size_t semi = pathEnv.find(L';', start);
        std::wstring seg = (semi == std::wstring::npos) ? pathEnv.substr(start) : pathEnv.substr(start, semi - start);
        if (!seg.empty() && seg != L"." && seg.front() != L'.') {
            fs::path cand = fs::path(seg) / L"ssh.exe";
            if (cand.is_absolute() && fs::is_regular_file(cand, ec) && !isReparsePoint(cand)) return cand.wstring();
        }
        if (semi == std::wstring::npos) break;
        start = semi + 1;
    }
    return {};
}

static std::mutex g_remoteJobMu;
static HANDLE g_remoteActiveJob = nullptr;
static std::atomic<bool> g_remoteCancelReq{false};

void stopRemoteCompileSsh() {
    g_remoteCancelReq.store(true);
    std::lock_guard<std::mutex> lk(g_remoteJobMu);
    if (g_remoteActiveJob) TerminateJobObject(g_remoteActiveJob, 1);
}

static Json runSshCancellable(const std::wstring& sshExe, const std::vector<std::wstring>& args,
                              const std::string& stdinData, DWORD timeoutMs, size_t maxOutBytes = 64ULL * 1024ULL * 1024ULL) {
    Json res = Json::object(); res["ok"] = false; res["exitCode"] = -1; res["stdout"] = ""; res["stderr"] = ""; res["cancelled"] = false;
    if (g_remoteCancelReq.load()) { res["cancelled"] = true; return res; }
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE outR = nullptr, outW = nullptr, errR = nullptr, errW = nullptr, inR = nullptr, inW = nullptr;
    if (!CreatePipe(&outR, &outW, &sa, 0) || !CreatePipe(&errR, &errW, &sa, 0) || !CreatePipe(&inR, &inW, &sa, 0)) {
        for (HANDLE h : {outR, outW, errR, errW, inR, inW}) if (h) CloseHandle(h);
        res["error"] = "Pipe creation failed"; return res;
    }
    SetHandleInformation(outR, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(errR, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(inW, HANDLE_FLAG_INHERIT, 0);

    std::wstring cmd = quoteWinArg(sshExe);
    for (const auto& a : args) { cmd.push_back(L' '); cmd += quoteWinArg(a); }
    STARTUPINFOW si{}; si.cb = sizeof(si); si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = inR; si.hStdOutput = outW; si.hStdError = errW;
    PROCESS_INFORMATION pi{};
    std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end()); cmdBuf.push_back(L'\0');
    HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
    if (hJob) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{}; jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }
    BOOL ok = CreateProcessW(sshExe.c_str(), cmdBuf.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &si, &pi);
    CloseHandle(outW); CloseHandle(errW); CloseHandle(inR);
    if (!ok) {
        CloseHandle(outR); CloseHandle(errR); CloseHandle(inW); if (hJob) CloseHandle(hJob);
        res["error"] = "Failed launching ssh.exe"; return res;
    }
    if (hJob) {
        AssignProcessToJobObject(hJob, pi.hProcess);
        std::lock_guard<std::mutex> lk(g_remoteJobMu);
        g_remoteActiveJob = hJob;
        if (g_remoteCancelReq.load()) TerminateJobObject(hJob, 1);
    }
    ResumeThread(pi.hThread);
    std::thread tIn([inW, stdinData]() {
        size_t off = 0;
        while (off < stdinData.size()) {
            DWORD wr = 0, ch = (DWORD)std::min<size_t>(stdinData.size() - off, 65536);
            if (!WriteFile(inW, stdinData.data() + off, ch, &wr, nullptr) || wr == 0) break;
            off += wr;
        }
        CloseHandle(inW);
    });
    std::string outStr, errStr;
    auto drain = [maxOutBytes](HANDLE h, std::string& dst, size_t cap) {
        char buf[16384]; DWORD n = 0;
        while (ReadFile(h, buf, sizeof(buf), &n, nullptr) && n > 0) {
            if (dst.size() < cap) dst.append(buf, std::min<size_t>(n, cap - dst.size()));
        }
        CloseHandle(h);
    };
    std::thread tOut(drain, outR, std::ref(outStr), maxOutBytes);
    std::thread tErr(drain, errR, std::ref(errStr), 1024 * 1024);
    DWORD wr = WaitForSingleObject(pi.hProcess, timeoutMs);
    if (wr == WAIT_TIMEOUT) {
        if (hJob) TerminateJobObject(hJob, 1); else TerminateProcess(pi.hProcess, 1);
    }
    DWORD ec = 1; GetExitCodeProcess(pi.hProcess, &ec);
    if (hJob) {
        std::lock_guard<std::mutex> lk(g_remoteJobMu);
        if (g_remoteActiveJob == hJob) g_remoteActiveJob = nullptr;
    }
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    if (hJob) CloseHandle(hJob);
    tIn.join(); tOut.join(); tErr.join();
    res["ok"] = (wr == WAIT_OBJECT_0 && ec == 0 && !g_remoteCancelReq.load());
    res["exitCode"] = (int)ec;
    res["cancelled"] = g_remoteCancelReq.load();
    res["stdout"] = std::move(outStr);
    res["stderr"] = std::move(errStr);
    return res;
}

static Json makeRemoteCompileError(const std::string& msg, const std::string& rootPath = "", const std::string& engine = "ssh", bool cancelled = false) {
    Json res = Json::object();
    res["ok"] = false; res["cancelled"] = cancelled; res["exitCode"] = -1; res["durationMs"] = 0.0;
    res["engine"] = engine; res["rootPath"] = rootPath; res["pdfPath"] = ""; res["localPdfPath"] = "";
    res["syncPdfPath"] = ""; res["cacheDir"] = ""; res["wroteBack"] = false; res["passes"] = 0; res["bibTool"] = "";
    res["log"] = msg; res["error"] = msg;
    Json ds = Json::array();
    if (!cancelled) {
        Json d = Json::object(); d["file"] = rootPath; d["line"] = 0; d["severity"] = "error"; d["message"] = msg;
        ds.push(std::move(d));
    }
    res["diagnostics"] = std::move(ds);
    return res;
}

Json remoteTestSsh(const std::string& host, int port, const std::string& remoteRoot, const std::string& engine) {
    if (!isSafeSshHost(host)) return errJson("Invalid SSH host name");
    if (port < 1 || port > 65535) return errJson("Invalid SSH port");
    if (!isSafeRemoteRoot(remoteRoot)) return errJson("Invalid remote directory path");
    std::string eng = isSafeRemoteEngine(engine) ? engine : "xelatex";
    std::wstring sshExe = findTrustedSshExe();
    if (sshExe.empty()) return errJson("Trusted OpenSSH client (ssh.exe) not found");

    std::string remoteCmd = "command -v " + eng + " >/dev/null 2>&1 && test -d " + remoteDirExpr(remoteRoot) + " && echo TEXLINE_SSH_OK";
    std::vector<std::wstring> args = {
        L"-o", L"BatchMode=yes",
        L"-o", L"ConnectTimeout=8",
        L"-o", L"StrictHostKeyChecking=accept-new",
        L"-p", std::to_wstring(port),
        L"--", utf8ToWide(host), utf8ToWide(remoteCmd),
    };
    g_remoteCancelReq.store(false);
    Json p = runSshCancellable(sshExe, args, "", 15000, 256 * 1024);
    std::string out = p.get("stdout") ? p.get("stdout")->asString() : "";
    std::string err = p.get("stderr") ? p.get("stderr")->asString() : "";
    bool ok = p.get("ok") && p.get("ok")->asBool() && out.find("TEXLINE_SSH_OK") != std::string::npos;
    Json res = Json::object();
    res["ok"] = ok;
    res["stdout"] = out;
    res["stderr"] = err;
    if (!ok) res["error"] = !err.empty() ? err : "SSH connection or remote engine/directory check failed";
    return res;
}

Json remoteCompileSsh(const std::wstring& activeFile, const std::wstring& userDataDir, const std::string& host, int port,
                      const std::string& remoteRoot, const std::string& engine, const std::string& syncMode) {
    auto t0 = std::chrono::steady_clock::now();
    std::string eng = isSafeRemoteEngine(engine) ? engine : "xelatex";
    std::string engTag = "ssh:" + eng;
    if (!isSafeSshHost(host)) return makeRemoteCompileError("Invalid SSH host name", wideToUtf8(activeFile), engTag);
    if (port < 1 || port > 65535) return makeRemoteCompileError("Invalid SSH port", wideToUtf8(activeFile), engTag);
    if (!isSafeRemoteRoot(remoteRoot)) return makeRemoteCompileError("Invalid remote directory path", wideToUtf8(activeFile), engTag);
    if (activeFile.empty()) return makeRemoteCompileError("Save document before remote compile", "", engTag);

    std::error_code ec;
    fs::path fp(activeFile);
    if (!fs::is_regular_file(fp, ec) || isReparsePoint(fp)) return makeRemoteCompileError("Active TeX file does not exist", wideToUtf8(activeFile), engTag);
    std::wstring sshExe = findTrustedSshExe();
    if (sshExe.empty()) return makeRemoteCompileError("Trusted OpenSSH client (ssh.exe) not found", wideToUtf8(activeFile), engTag);

    std::wstring rootFile; std::string detectedEng;
    detectRootAndEngine(activeFile, eng, rootFile, detectedEng);
    fs::path activeDir = fs::weakly_canonical(fp.parent_path(), ec);
    fs::path rootP(rootFile);
    fs::path rootCanon = fs::weakly_canonical(rootP, ec);
    // Confine detected root within the active file's directory tree so % !TEX root cannot upload outside the project
    fs::path relCheck = rootCanon.lexically_relative(activeDir);
    if (relCheck.empty() || relCheck.is_absolute() || relCheck.wstring().rfind(L"..", 0) == 0) {
        rootP = fp;
        rootCanon = fs::weakly_canonical(fp, ec);
    }
    fs::path workDir = rootP.parent_path();
    std::string fileNameUtf8 = wideToUtf8(rootP.filename().wstring());
    std::string stemUtf8 = wideToUtf8(rootP.stem().wstring());
    if (fileNameUtf8.empty() || fileNameUtf8.find('/') != std::string::npos || fileNameUtf8.find('\\') != std::string::npos || fileNameUtf8[0] == '-') {
        return makeRemoteCompileError("Unsafe filename for remote compile", wideToUtf8(rootP.wstring()), engTag);
    }

    fs::path cacheDir(resolveBuildCacheDirW(workDir.wstring(), userDataDir, !userDataDir.empty()));
    if (!hasNoReparseInAncestors(cacheDir) || (fs::exists(cacheDir, ec) && isReparsePoint(cacheDir))) {
        return makeRemoteCompileError("Refused symlinked local build cache", wideToUtf8(rootP.wstring()), engTag);
    }
    fs::create_directories(cacheDir, ec);
    if (ec || isReparsePoint(cacheDir)) return makeRemoteCompileError("Cannot create local private cache directory", wideToUtf8(rootP.wstring()), engTag);

    g_remoteCancelReq.store(false);
    auto baseSshArgs = [&](const std::string& remoteCmd) {
        return std::vector<std::wstring>{
            L"-o", L"BatchMode=yes", L"-o", L"ConnectTimeout=8", L"-o", L"StrictHostKeyChecking=accept-new",
            L"-p", std::to_wstring(port), L"--", utf8ToWide(host), utf8ToWide(remoteCmd),
        };
    };

    std::string dirExpr = remoteDirExpr(remoteRoot);
    static std::atomic<uint32_t> jobSeq{0};
    std::string jobId = "texline-" + std::to_string(GetCurrentProcessId()) + "-" + std::to_string(GetTickCount64()) + "-" + std::to_string(++jobSeq);
    std::string remoteOutDir = "/tmp/" + jobId + "-out";
    std::string remoteWorkExpr = dirExpr;
    std::string cleanupCmd = "rm -rf " + posixSingleQuote(remoteOutDir);

    if (syncMode == "scp-upload") {
        std::string remoteSrcDir = "/tmp/" + jobId + "-src";
        cleanupCmd += " " + posixSingleQuote(remoteSrcDir);
        Json mk = runSshCancellable(sshExe, baseSshArgs("mkdir -p " + posixSingleQuote(remoteSrcDir) + " " + posixSingleQuote(remoteOutDir)), "", 15000, 64 * 1024);
        if (mk.get("cancelled")->asBool()) return makeRemoteCompileError("Remote compile cancelled", wideToUtf8(rootP.wstring()), engTag, true);
        if (!mk.get("ok")->asBool()) return makeRemoteCompileError("Failed creating remote scratch dir: " + mk.get("stderr")->asString(), wideToUtf8(rootP.wstring()), engTag);

        // Stream validated project text sources directly via ssh stdin (zero scp shell injection / globbing!)
        std::vector<fs::path> uploadFiles = {rootP};
        for (const auto& entry : fs::directory_iterator(workDir, fs::directory_options::skip_permission_denied, ec)) {
            if (ec || uploadFiles.size() >= 64) break;
            if (!entry.is_regular_file(ec) || isReparsePoint(entry.path()) || entry.path() == rootP) continue;
            std::wstring ext = entry.path().extension().wstring();
            std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
            if (ext == L".tex" || ext == L".bib" || ext == L".sty" || ext == L".cls" || ext == L".bst") {
                uploadFiles.push_back(entry.path());
            }
        }
        for (const auto& uf : uploadFiles) {
            std::string fbytes;
            if (!readAllBytes(uf, fbytes, 16ULL * 1024ULL * 1024ULL)) continue;
            std::string uName = wideToUtf8(uf.filename().wstring());
            if (uName.find('/') != std::string::npos || uName.find('\\') != std::string::npos) continue;
            Json up = runSshCancellable(sshExe, baseSshArgs("cat > " + posixSingleQuote(remoteSrcDir + "/" + uName)), fbytes, 30000, 64 * 1024);
            if (up.get("cancelled")->asBool()) {
                runSshCancellable(sshExe, baseSshArgs(cleanupCmd), "", 8000, 16 * 1024);
                return makeRemoteCompileError("Remote compile cancelled", wideToUtf8(rootP.wstring()), engTag, true);
            }
            if (!up.get("ok")->asBool()) {
                runSshCancellable(sshExe, baseSshArgs(cleanupCmd), "", 8000, 16 * 1024);
                return makeRemoteCompileError("Failed uploading " + uName + ": " + up.get("stderr")->asString(), wideToUtf8(rootP.wstring()), engTag);
            }
        }
        remoteWorkExpr = posixSingleQuote(remoteSrcDir);
    }

    // Never execute untrusted .latexmkrc (-norc) and always isolate output under /tmp (never polluting shared cloud dir!)
    std::string buildCmd = (eng == "latexmk")
        ? ("latexmk -norc -pdf -synctex=1 -interaction=nonstopmode -file-line-error -outdir=" + posixSingleQuote(remoteOutDir) + " " + posixSingleQuote(fileNameUtf8))
        : (eng + " -synctex=1 -interaction=nonstopmode -file-line-error -output-directory=" + posixSingleQuote(remoteOutDir) + " " + posixSingleQuote(fileNameUtf8));
    std::string fullRemote = "mkdir -p " + posixSingleQuote(remoteOutDir) + " && cd " + remoteWorkExpr + " && " + buildCmd;
    Json proc = runSshCancellable(sshExe, baseSshArgs(fullRemote), "", 120000, 4ULL * 1024ULL * 1024ULL);
    bool wasCancelled = proc.get("cancelled") && proc.get("cancelled")->asBool();
    std::string logText = (proc.get("stdout") ? proc.get("stdout")->asString() : "") + "\n" + (proc.get("stderr") ? proc.get("stderr")->asString() : "");
    int exitCode = proc.get("exitCode") ? proc.get("exitCode")->asInt(-1) : -1;

    fs::path localPdf = cacheDir / (rootP.stem().wstring() + L".pdf");
    fs::path localSync = cacheDir / (rootP.stem().wstring() + L".synctex.gz");
    bool downloadedPdf = false;
    if (!wasCancelled && exitCode == 0) {
        Json dlPdf = runSshCancellable(sshExe, baseSshArgs("cat " + posixSingleQuote(remoteOutDir + "/" + stemUtf8 + ".pdf")), "", 45000, 64ULL * 1024ULL * 1024ULL);
        std::string pdfBytes = dlPdf.get("stdout") ? dlPdf.get("stdout")->asString() : "";
        if (dlPdf.get("ok")->asBool() && pdfBytes.size() >= 8 && pdfBytes.rfind("%PDF-", 0) == 0) {
            std::string wrErr;
            if (writeBytesAtomicUnique(localPdf, pdfBytes, wrErr)) {
                downloadedPdf = true;
                // Snapshot exact local source that matches this remote compile
                copyFileAtomicWithRetry(rootP.wstring(), (cacheDir / (rootP.stem().wstring() + L".built-source.tex")).wstring());
                Json dlSync = runSshCancellable(sshExe, baseSshArgs("cat " + posixSingleQuote(remoteOutDir + "/" + stemUtf8 + ".synctex.gz")), "", 20000, 32ULL * 1024ULL * 1024ULL);
                std::string syncBytes = dlSync.get("stdout") ? dlSync.get("stdout")->asString() : "";
                if (dlSync.get("ok")->asBool() && syncBytes.size() >= 10) {
                    writeBytesAtomicUnique(localSync, syncBytes, wrErr);
                } else {
                    // Remove stale local synctex so old mappings never pair with new PDF
                    DeleteFileW(localSync.c_str());
                }
            } else {
                logText += "\n[local commit failed] " + wrErr;
            }
        } else {
            logText += "\n[remote pdf download failed] " + (dlPdf.get("stderr") ? dlPdf.get("stderr")->asString() : "");
        }
    }
    // Best-effort cleanup of remote /tmp job directories
    if (!g_remoteCancelReq.load()) runSshCancellable(sshExe, baseSshArgs(cleanupCmd), "", 8000, 16 * 1024);

    int64_t ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    auto diags = parseTexDiagnostics(logText, wideToUtf8(rootP.wstring()));
    Json dArr = Json::array();
    for (const auto& d : diags) {
        Json it = Json::object();
        it["file"] = d.file; it["line"] = d.line; it["severity"] = d.severity; it["message"] = d.message;
        dArr.push(std::move(it));
    }
    Json res = Json::object();
    res["ok"] = (!wasCancelled && exitCode == 0 && downloadedPdf);
    res["cancelled"] = wasCancelled;
    res["exitCode"] = exitCode;
    res["durationMs"] = (double)ms;
    res["engine"] = engTag;
    res["rootPath"] = wideToUtf8(rootP.wstring());
    res["pdfPath"] = downloadedPdf ? wideToUtf8(localPdf.wstring()) : "";
    res["localPdfPath"] = downloadedPdf ? wideToUtf8(localPdf.wstring()) : "";
    res["syncPdfPath"] = wideToUtf8((workDir / (rootP.stem().wstring() + L".pdf")).wstring());
    res["cacheDir"] = wideToUtf8(cacheDir.wstring());
    res["wroteBack"] = false;
    res["passes"] = 1;
    res["bibTool"] = "";
    res["log"] = std::move(logText);
    res["diagnostics"] = std::move(dArr);
    if (!res["ok"].asBool()) res["error"] = wasCancelled ? "Remote compile cancelled" : "Remote SSH compile failed";
    return res;
}

Json httpRequestJson(const std::wstring& host, int port, bool useHttps, const std::wstring& method,
                     const std::wstring& path, const std::string& body, const std::wstring& extraHeaders) {
    Json res = Json::object(); res["ok"] = false; res["status"] = 0; res["body"] = "";
    HINTERNET hSess = WinHttpOpen(TEXLINE_VERSION_UA_WSTR, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!hSess) { res["error"] = "WinHttpOpen failed"; return res; }
    WinHttpSetTimeouts(hSess, 6000, 6000, 10000, 10000);
    HINTERNET hConn = WinHttpConnect(hSess, host.c_str(), (INTERNET_PORT)port, 0);
    if (!hConn) { WinHttpCloseHandle(hSess); res["error"] = "WinHttpConnect failed"; return res; }
    HINTERNET hReq = WinHttpOpenRequest(hConn, method.c_str(), path.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, useHttps ? WINHTTP_FLAG_SECURE : 0);
    if (!hReq) { WinHttpCloseHandle(hConn); WinHttpCloseHandle(hSess); res["error"] = "WinHttpOpenRequest failed"; return res; }
    if (!extraHeaders.empty()) WinHttpAddRequestHeaders(hReq, extraHeaders.c_str(), (DWORD)extraHeaders.size(), WINHTTP_ADDREQ_FLAG_ADD);
    BOOL sent = WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0, body.empty() ? WINHTTP_NO_REQUEST_DATA : (LPVOID)body.data(), (DWORD)body.size(), (DWORD)body.size(), 0);
    if (sent && WinHttpReceiveResponse(hReq, nullptr)) {
        DWORD sc = 0, scSz = sizeof(sc);
        WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &sc, &scSz, WINHTTP_NO_HEADER_INDEX);
        std::string resp; DWORD avail = 0;
        while (WinHttpQueryDataAvailable(hReq, &avail) && avail > 0 && resp.size() <= 2 * 1024 * 1024) {
            std::string chunk(avail, '\0'); DWORD rd = 0;
            if (WinHttpReadData(hReq, chunk.data(), avail, &rd) && rd > 0) resp.append(chunk.data(), rd);
        }
        res["status"] = (int)sc; res["ok"] = (sc >= 200 && sc < 300); res["body"] = std::move(resp);
    } else res["error"] = "Network request failed or timed out";
    WinHttpCloseHandle(hReq); WinHttpCloseHandle(hConn); WinHttpCloseHandle(hSess);
    return res;
}

std::string sha256Hex(const std::string& data) {
    static constexpr uint32_t K[64] = {
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    };
    uint32_t H[8] = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
    auto rotr = [](uint32_t x, uint32_t n) { return (x >> n) | (x << (32 - n)); };
    auto processBlock = [&](const unsigned char* blk) {
        uint32_t w[64];
        for (int i = 0; i < 16; ++i)
            w[i] = ((uint32_t)blk[i*4] << 24) | ((uint32_t)blk[i*4+1] << 16) | ((uint32_t)blk[i*4+2] << 8) | blk[i*4+3];
        for (int i = 16; i < 64; ++i)
            w[i] = w[i-16] + (rotr(w[i-15],7)^rotr(w[i-15],18)^(w[i-15]>>3)) + w[i-7] + (rotr(w[i-2],17)^rotr(w[i-2],19)^(w[i-2]>>10));
        uint32_t a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
        for (int i = 0; i < 64; ++i) {
            uint32_t t1 = h + (rotr(e,6)^rotr(e,11)^rotr(e,25)) + ((e&f)^((~e)&g)) + K[i] + w[i];
            uint32_t t2 = (rotr(a,2)^rotr(a,13)^rotr(a,22)) + ((a&b)^(a&c)^(b&c));
            h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
        }
        H[0]+=a; H[1]+=b; H[2]+=c; H[3]+=d; H[4]+=e; H[5]+=f; H[6]+=g; H[7]+=h;
    };
    const auto* raw = reinterpret_cast<const unsigned char*>(data.data());
    const size_t n = data.size();
    const size_t fullBytes = n & ~size_t(63);
    for (size_t off = 0; off < fullBytes; off += 64) processBlock(raw + off);
    unsigned char tail[128]{};
    const size_t rem = n - fullBytes;
    if (rem > 0) std::memcpy(tail, raw + fullBytes, rem);
    tail[rem] = 0x80;
    const size_t totalTailLen = (rem < 56) ? 64 : 128;
    const uint64_t bitLen = (uint64_t)n * 8ULL;
    for (int i = 0; i < 8; ++i) tail[totalTailLen - 8 + i] = (unsigned char)((bitLen >> ((7 - i) * 8)) & 0xFF);
    processBlock(tail);
    if (totalTailLen == 128) processBlock(tail + 64);
    static constexpr char HEX[] = "0123456789abcdef";
    std::string out; out.reserve(64);
    for (int i = 0; i < 8; ++i) for (int s = 28; s >= 0; s -= 4) out.push_back(HEX[(H[i] >> s) & 0xF]);
    return out;
}

std::string encodeBase64(const std::string& data) {
    static constexpr char TBL[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out; out.reserve(((data.size() + 2) / 3) * 4);
    const auto* b = reinterpret_cast<const unsigned char*>(data.data());
    for (size_t i = 0, n = data.size(); i < n; i += 3) {
        uint32_t v = ((uint32_t)b[i] << 16) | (i + 1 < n ? ((uint32_t)b[i+1] << 8) : 0) | (i + 2 < n ? b[i+2] : 0);
        out.push_back(TBL[(v >> 18) & 0x3F]); out.push_back(TBL[(v >> 12) & 0x3F]);
        out.push_back(i + 1 < n ? TBL[(v >> 6) & 0x3F] : '='); out.push_back(i + 2 < n ? TBL[v & 0x3F] : '=');
    }
    return out;
}

static std::mutex g_collabWriteMu;

static Json verifyCasAndWriteLocked(const fs::path& target, const std::string& bytes, const std::string& expectedSha256, size_t maxReadBytes) {
    Json res = Json::object(); res["ok"] = false;
    std::error_code ec;
    bool failIfExists = (expectedSha256 == "__ABSENT__"), existsNow = fs::exists(target, ec);
    if (failIfExists) {
        if (existsNow) {
            std::string cur; res["conflict"] = true;
            if (readAllBytes(target, cur, maxReadBytes)) res["currentSha256"] = sha256Hex(cur);
            return res;
        }
    } else if (!expectedSha256.empty()) {
        if (!existsNow) { res["conflict"] = true; res["currentSha256"] = ""; return res; }
        std::string cur;
        if (!readAllBytes(target, cur, maxReadBytes)) { res["error"] = "Cannot verify existing file before write"; return res; }
        std::string curHash = sha256Hex(cur);
        if (curHash != expectedSha256) { res["conflict"] = true; res["currentSha256"] = curHash; return res; }
    }
    std::string err; bool existsConflict = false;
    if (!writeBytesAtomicUnique(target, bytes, err, failIfExists, &existsConflict)) {
        if (existsConflict) { res["conflict"] = true; return res; }
        res["error"] = err; return res;
    }
    res["ok"] = true; res["sha256"] = sha256Hex(bytes);
    return res;
}

Json collabReadJsonFile(const std::wstring& docDir, const std::string& relPath) {
    Json res = Json::object(); res["exists"] = false; res["content"] = ""; res["sha256"] = "";
    if (docDir.empty()) return res;
    std::error_code ec; fs::path root(docDir), collabRoot = root / L".texline-collab", target;
    if (!fs::is_directory(collabRoot, ec) || isReparsePoint(root) || isReparsePoint(collabRoot) || !resolveSafePathNoReparse(collabRoot, relPath, target)) return res;
    std::string bytes;
    if (!readAllBytes(target, bytes, 12ULL * 1024ULL * 1024ULL)) return res;
    res["exists"] = true; res["sha256"] = sha256Hex(bytes); res["content"] = std::move(bytes);
    return res;
}

Json collabWriteJsonFile(const std::wstring& docDir, const std::string& relPath, const std::string& content, const std::string& expectedSha256) {
    std::lock_guard<std::mutex> lk(g_collabWriteMu);
    if (docDir.empty() || !isSafeProjectRelPath(relPath)) return errJson("Invalid collaboration path");
    std::error_code ec; fs::path root(docDir), target;
    if (!fs::is_directory(root, ec) || !hasNoReparseInAncestors(root)) return errJson("Invalid project directory");
    if (!resolveSafePathNoReparse(root / L".texline-collab", relPath, target)) return errJson("Refused writing through symlinked collaboration path");
    return verifyCasAndWriteLocked(target, content, expectedSha256, 12ULL * 1024ULL * 1024ULL);
}

Json collabListProjectFiles(const std::wstring& docDir) {
    Json res = Json::object(), files = Json::array(); int skipped = 0;
    std::error_code ec; fs::path root(docDir);
    if (docDir.empty() || !fs::is_directory(root, ec) || isReparsePoint(root)) { res["files"] = std::move(files); res["skippedCount"] = 0; return res; }
    auto isAllowed = [](const fs::path& p) {
        std::wstring e = p.extension().wstring(); std::transform(e.begin(), e.end(), e.begin(), ::towlower);
        if (e == L".tex" || e == L".bib" || e == L".cls" || e == L".sty" || e == L".bst" || e == L".png" || e == L".jpg" || e == L".jpeg" || e == L".svg" || e == L".dat" || e == L".csv" || e == L".txt") return true;
        if (e == L".pdf") { fs::path sib = p; sib.replace_extension(L".tex"); std::error_code sec; return !fs::is_regular_file(sib, sec); }
        return false;
    };
    auto walk = [&](auto& self, const fs::path& dir, const std::wstring& relPrefix, int depth) -> void {
        if (depth > 4 || files.arr.size() >= 300 || isReparsePoint(dir)) return;
        std::error_code itEc;
        for (fs::directory_iterator it(dir, itEc), end; !itEc && it != end; it.increment(itEc)) {
            if (files.arr.size() >= 300) { ++skipped; break; }
            const fs::path ep = it->path();
            DWORD attr = GetFileAttributesW(ep.c_str());
            if (attr == INVALID_FILE_ATTRIBUTES || isRedirectingReparsePointAttrW(ep.wstring(), attr)) { ++skipped; continue; }
            std::wstring fname = ep.filename().wstring();
            std::wstring low = fname; std::transform(low.begin(), low.end(), low.begin(), ::towlower);
            std::wstring relW = relPrefix.empty() ? fname : (relPrefix + L"/" + fname);
            if (attr & FILE_ATTRIBUTE_DIRECTORY) {
                if (low == L".git" || low == L".texline-cache" || low == L".texline-collab" || low == L"node_modules" || low == L"out") continue;
                self(self, ep, relW, depth + 1);
            } else if (isAllowed(ep)) {
                std::string bytes;
                if (!readAllBytes(ep, bytes, 6ULL * 1024ULL * 1024ULL)) { ++skipped; continue; }
                Json item = Json::object(); item["relPath"] = wideToUtf8(relW); item["size"] = (int64_t)bytes.size(); item["sha256"] = sha256Hex(bytes);
                files.arr.push_back(std::move(item));
            }
        }
    };
    walk(walk, root, L"", 0);
    res["files"] = std::move(files); res["skippedCount"] = skipped;
    return res;
}

Json collabReadFileBase64(const std::wstring& docDir, const std::string& relPath) {
    if (docDir.empty()) return errJson("Invalid project directory");
    fs::path target;
    if (!resolveSafePathNoReparse(fs::path(docDir), relPath, target)) return errJson("Invalid or symlinked path");
    std::string bytes;
    if (!readAllBytes(target, bytes, 8ULL * 1024ULL * 1024ULL)) return errJson("Cannot read file");
    Json res = Json::object(); res["ok"] = true; res["size"] = (int64_t)bytes.size(); res["sha256"] = sha256Hex(bytes); res["bytesBase64"] = encodeBase64(bytes);
    return res;
}

Json collabWriteFileBase64(const std::wstring& docDir, const std::string& relPath, const std::string& bytesBase64, const std::string& expectedSha256) {
    std::lock_guard<std::mutex> lk(g_collabWriteMu);
    if (docDir.empty()) return errJson("Invalid project directory");
    fs::path target;
    if (!resolveSafePathNoReparse(fs::path(docDir), relPath, target)) return errJson("Invalid or symlinked path");
    std::string bytes;
    if (!decodeBase64Strict(bytesBase64, bytes, 8ULL * 1024ULL * 1024ULL, true)) return errJson("Invalid base64 payload");
    return verifyCasAndWriteLocked(target, bytes, expectedSha256, 8ULL * 1024ULL * 1024ULL);
}

Json collabRunSnapshotLatexdiff(const TexToolchain& tc, const std::wstring& workDir, const std::string& rootRelPath,
                                const Json& oldFilesArr, const Json& newFilesArr, const std::string& engine,
                                const std::wstring& userDataDir, bool isolateCache) {
    if (workDir.empty() || !isSafeProjectRelPath(rootRelPath)) return errJson("Invalid snapshot diff target");
    std::wstring diffExe = findBinary(L"latexdiff.exe", tc.binDir);
    if (diffExe.empty()) diffExe = findBinary(L"latexdiff.bat", tc.binDir);
    if (diffExe.empty()) return errJson("latexdiff executable not found in TeX Live");
    std::error_code ec; fs::path wDir(workDir);
    bool usePrivate = isolateCache && !userDataDir.empty();
    fs::path cacheRoot = usePrivate ? fs::path(resolveBuildCacheDirW(wDir.wstring(), userDataDir, true)) : (wDir / L".texline-cache");
    if (!fs::is_directory(wDir, ec) || !hasNoReparseInAncestors(wDir) || (fs::exists(cacheRoot, ec) && !hasNoReparseInAncestors(cacheRoot))) return errJson("Invalid workspace or cache directory");

    static std::atomic<uint32_t> snapSeq{0};
    std::string tag = "snap-diff-" + std::to_string(GetTickCount64()) + "-" + std::to_string(++snapSeq);
    fs::path baseDir = cacheRoot / utf8ToWide(tag), oldDir = baseDir / L"old", newDir = baseDir / L"new";
    if ((!fs::create_directories(oldDir, ec) && !fs::is_directory(oldDir, ec)) || (!fs::create_directories(newDir, ec) && !fs::is_directory(newDir, ec))) {
        fs::remove_all(baseDir, ec); return errJson("Failed creating isolated diff scratch dir");
    }
    size_t aggBytes = 0;
    auto writeTree = [&](const fs::path& dst, const Json& arr, std::string& err) -> bool {
        if (arr.type != Json::Array || arr.arr.size() > 300) { err = "Snapshot tree exceeds file count limit"; return false; }
        for (const auto& it : arr.arr) {
            std::string rel = it.get("relPath") ? it.get("relPath")->asString() : "", b64 = it.get("bytesBase64") ? it.get("bytesBase64")->asString() : "", expSha = it.get("sha256") ? it.get("sha256")->asString() : "";
            fs::path target; std::string bytes;
            if (!resolveSafePathNoReparse(dst, rel, target)) { err = "Unsafe file path in snapshot: " + rel; return false; }
            if (!decodeBase64Strict(b64, bytes, 8ULL * 1024ULL * 1024ULL, true)) { err = "Corrupt snapshot payload for: " + rel; return false; }
            if (!expSha.empty() && sha256Hex(bytes) != expSha) { err = "Snapshot integrity mismatch (SHA-256) for: " + rel; return false; }
            if ((aggBytes += bytes.size()) > 24ULL * 1024ULL * 1024ULL) { err = "Snapshot diff payload exceeds 24 MiB limit"; return false; }
            if (!writeBytesAtomicUnique(target, bytes, err)) return false;
        }
        return true;
    };
    std::string treeErr;
    if (!writeTree(oldDir, oldFilesArr, treeErr) || !writeTree(newDir, newFilesArr, treeErr)) { fs::remove_all(baseDir, ec); return errJson(treeErr.empty() ? "Failed materializing snapshot trees" : treeErr); }
    fs::path oldRoot, newRoot;
    if (!resolveSafePathNoReparse(oldDir, rootRelPath, oldRoot) || !resolveSafePathNoReparse(newDir, rootRelPath, newRoot) || !fs::is_regular_file(oldRoot, ec) || !fs::is_regular_file(newRoot, ec)) {
        fs::remove_all(baseDir, ec); return errJson("Root .tex missing in one of the snapshots");
    }
    Json res = runLatexdiffPipeline(tc, diffExe, newDir.wstring(), oldRoot.wstring(), newRoot.wstring(), {L"--type=UNDERLINE"}, tag, "milestone_diff", engine, true);
    if (!res["ok"].asBool()) fs::remove_all(baseDir, ec);
    return res;
}

bool isSafeGitArgList(const std::vector<std::wstring>& args, std::string& reason) {
    if (args.empty()) { reason = "Empty git arguments"; return false; }
    static const std::vector<std::wstring> kAllowed = {
        L"status", L"diff", L"log", L"branch", L"checkout", L"switch", L"add", L"reset", L"commit",
        L"apply", L"show", L"rev-parse", L"remote", L"fetch", L"pull", L"push", L"stash", L"init", L"merge-base"
    };
    std::wstring cmd0 = args[0]; std::transform(cmd0.begin(), cmd0.end(), cmd0.begin(), ::towlower);
    if (std::find(kAllowed.begin(), kAllowed.end(), cmd0) == kAllowed.end()) { reason = "Disallowed git subcommand"; return false; }
    if (cmd0 == L"reset" && (args.size() != 4 || args[1] != L"HEAD" || args[2] != L"--" || args[3].empty())) { reason = "Only single-file unstage (git reset HEAD -- <path>) is allowed"; return false; }
    if (cmd0 == L"checkout" && (args.size() != 3 || args[1] != L"-b" || args[2].empty() || args[2][0] == L'-')) { reason = "Only branch creation (git checkout -b <branch>) is allowed"; return false; }
    if (cmd0 == L"switch" && (args.size() != 2 || args[1].empty() || args[1][0] == L'-')) { reason = "Only plain branch switch (git switch <branch>) is allowed"; return false; }
    if (cmd0 == L"pull" && (args.size() != 2 || (args[1] != L"--ff-only" && args[1] != L"--no-rebase"))) { reason = "Disallowed git pull option"; return false; }
    if (cmd0 == L"push" && args.size() != 1) { reason = "Only plain non-force git push is allowed"; return false; }
    if (cmd0 == L"stash" && (args.size() != 2 || args[1] != L"push")) { reason = "Only git stash push is allowed"; return false; }
    if (cmd0 == L"apply" && (args.size() != 4 || args[1] != L"--cached" || args[2] != L"--unidiff-zero" || args[3] != L"-")) { reason = "Only staged hunk apply is allowed"; return false; }
    if (cmd0 == L"remote") {
        if (args.size() < 2) { reason = "Incomplete git remote command"; return false; }
        std::wstring sub = args[1]; std::transform(sub.begin(), sub.end(), sub.begin(), ::towlower);
        if (sub != L"get-url" && sub != L"-v") { reason = "Disallowed git remote mutation"; return false; }
    }
    static const std::vector<std::wstring> kExactBan = {
        L"-c", L"--config-env", L"--upload-pack", L"--receive-pack", L"--exec-path", L"--git-dir", L"--work-tree", L"--namespace", L"--super-prefix", L"--bare", L"--template", L"--force", L"-f", L"--hard"
    };
    static const std::vector<std::wstring> kPrefBan = {L"--config-env=", L"--upload-pack=", L"--receive-pack=", L"--exec-path=", L"--git-dir=", L"--work-tree=", L"--template="};
    for (size_t i = 1; i < args.size(); ++i) {
        std::wstring low = args[i]; std::transform(low.begin(), low.end(), low.begin(), ::towlower);
        bool bad = std::find(kExactBan.begin(), kExactBan.end(), low) != kExactBan.end() ||
                   std::any_of(kPrefBan.begin(), kPrefBan.end(), [&](const auto& p) { return low.rfind(p, 0) == 0; }) ||
                   (low.rfind(L"-c", 0) == 0 && low.size() > 2 && low.find(L'=') != std::wstring::npos);
        if (bad) { reason = "Disallowed git configuration or destructive override"; return false; }
    }
    return true;
}

Json gitSafeClone(const std::string& url, const std::wstring& targetDir) {
    std::string trimmed = url;
    while (!trimmed.empty() && (trimmed.back() == ' ' || trimmed.back() == '\r' || trimmed.back() == '\n' || trimmed.back() == '\t')) trimmed.pop_back();
    size_t st = 0; while (st < trimmed.size() && (trimmed[st] == ' ' || trimmed[st] == '\t')) ++st;
    trimmed = trimmed.substr(st);
    bool badCh = std::any_of(trimmed.begin(), trimmed.end(), [](unsigned char c) { return c <= 0x20 || c == 0x7F; });
    bool isHttps = trimmed.rfind("https://", 0) == 0 && trimmed.size() > 8;
    bool isSsh = trimmed.rfind("git@", 0) == 0 && trimmed.find(':', 4) != std::string::npos && trimmed.find(':', 4) > 4 && trimmed.find(':', 4) + 1 < trimmed.size() && trimmed.find("..") == std::string::npos;
    if (badCh || (!isHttps && !isSsh) || trimmed.empty() || trimmed[0] == '-' || targetDir.empty()) return errJson("Invalid repository URL (use https:// or git@host:repo)");
    fs::path tPath(targetDir), parent = tPath.parent_path(); std::error_code ec;
    if (parent.empty() || !fs::is_directory(parent, ec) || !hasNoReparseInAncestors(parent) || (fs::exists(tPath, ec) && isReparsePoint(tPath))) return errJson("Invalid clone destination directory");
    Json p = runProcessArgs(L"git.exe", {L"-c", L"core.hooksPath=NUL", L"-c", L"core.fsmonitor=false", L"-c", L"protocol.file.allow=never", L"-c", L"protocol.ext.allow=never", L"clone", L"--", utf8ToWide(trimmed), targetDir}, parent.wstring(), "", 120000);
    Json res = Json::object();
    res["ok"] = p.get("ok") && p.get("ok")->asBool();
    res["stdout"] = p.get("stdout") ? p.get("stdout")->asString() : "";
    res["stderr"] = p.get("stderr") ? p.get("stderr")->asString() : "";
    res["targetDir"] = wideToUtf8(targetDir);
    if (!res["ok"].asBool()) res["error"] = res["stderr"].asString().empty() ? "git clone failed" : res["stderr"].asString();
    return res;
}

} // namespace texline
