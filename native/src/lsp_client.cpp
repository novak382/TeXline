#include "lsp_client.h"
#include "extra_ops.h"
#include "version_gen.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>

namespace fs = std::filesystem;

namespace texline {
namespace {

struct PendingLspReq {
    std::mutex mu; std::condition_variable cv;
    bool done = false, ok = false;
    Json result; std::string error;
};

struct LspRuntime {
    std::mutex lifeMu, writeMu, pendingMu;
    HANDLE hProcess = nullptr, hJob = nullptr, hStdinW = nullptr, hStdoutR = nullptr;
    std::thread readerThread;
    std::atomic<bool> running{false};
    std::atomic<int64_t> nextId{1};
    std::wstring exePath; std::string rootUri;
    LspEventEmitter emitter;
    std::unordered_map<int64_t, std::shared_ptr<PendingLspReq>> pending;
} g_lsp;

std::wstring findTexlabBinary(const TexToolchain& tc) {
    std::error_code ec;
    if (!tc.binDir.empty()) { fs::path c = fs::path(tc.binDir) / L"texlab.exe"; if (fs::is_regular_file(c, ec)) return c.wstring(); }
    wchar_t buf[MAX_PATH * 2]{};
    DWORD n = SearchPathW(nullptr, L"texlab.exe", nullptr, (DWORD)std::size(buf), buf, nullptr);
    return (n > 0 && n < std::size(buf)) ? std::wstring(buf, n) : L"";
}

std::string filePathToUri(const std::wstring& rawPath) {
    if (rawPath.empty()) return "";
    std::string u8 = wideToUtf8(rawPath); std::replace(u8.begin(), u8.end(), '\\', '/');
    std::string out = (!u8.empty() && u8[0] == '/') ? "file://" : "file:///";
    static constexpr char HEX[] = "0123456789ABCDEF";
    for (unsigned char c : u8) {
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '/' || c == ':' || c == '-' || c == '_' || c == '.' || c == '~') out.push_back((char)c);
        else { out.push_back('%'); out.push_back(HEX[(c >> 4) & 0xF]); out.push_back(HEX[c & 0xF]); }
    }
    return out;
}

bool writeFrameLocked(const std::string& body) {
    if (!g_lsp.hStdinW) return false;
    std::string frame = "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
    for (size_t off = 0; off < frame.size(); ) {
        DWORD wr = 0, chunk = (DWORD)std::min<size_t>(frame.size() - off, 65536);
        if (!WriteFile(g_lsp.hStdinW, frame.data() + off, chunk, &wr, nullptr) || wr == 0) return false;
        off += wr;
    }
    return true;
}

bool sendJsonMessage(const Json& msg) { std::lock_guard<std::mutex> lk(g_lsp.writeMu); return writeFrameLocked(msg.dump()); }

void failAllPending(const std::string& why) {
    std::unordered_map<int64_t, std::shared_ptr<PendingLspReq>> copy;
    { std::lock_guard<std::mutex> lk(g_lsp.pendingMu); copy.swap(g_lsp.pending); }
    for (auto& kv : copy) {
        std::lock_guard<std::mutex> rlk(kv.second->mu);
        kv.second->done = true; kv.second->ok = false; kv.second->error = why; kv.second->cv.notify_all();
    }
}

size_t parseContentLengthHeader(std::string hdr) {
    std::transform(hdr.begin(), hdr.end(), hdr.begin(), [](unsigned char c) { return (char)((c >= 'A' && c <= 'Z') ? (c - 'A' + 'a') : c); });
    auto pos = hdr.find("content-length:");
    if (pos == std::string::npos) return 0;
    pos += 15; while (pos < hdr.size() && (hdr[pos] == ' ' || hdr[pos] == '\t')) ++pos;
    size_t len = 0;
    while (pos < hdr.size() && hdr[pos] >= '0' && hdr[pos] <= '9') { len = len * 10 + (size_t)(hdr[pos++] - '0'); if (len > 32ULL * 1024ULL * 1024ULL) return 0; }
    return len;
}

void handleIncomingMessage(const Json& msg) {
    if (msg.type != Json::Object) return;
    const Json *idF = msg.get("id"), *methF = msg.get("method");
    if (idF && !methF) {
        std::shared_ptr<PendingLspReq> req;
        { std::lock_guard<std::mutex> lk(g_lsp.pendingMu); if (auto it = g_lsp.pending.find((int64_t)idF->asNumber(-1)); it != g_lsp.pending.end()) { req = it->second; g_lsp.pending.erase(it); } }
        if (req) {
            std::lock_guard<std::mutex> rlk(req->mu); req->done = true;
            if (const Json* err = msg.get("error")) { req->ok = false; req->error = err->get("message") ? err->get("message")->asString("LSP error") : err->dump(); }
            else { req->ok = true; req->result = msg.get("result") ? *msg.get("result") : Json(nullptr); }
            req->cv.notify_all();
        }
        return;
    }
    if (idF && methF) {
        Json resp = Json::object(); resp["jsonrpc"] = "2.0"; resp["id"] = *idF;
        if (methF->asString() == "workspace/configuration") {
            Json arr = Json::array();
            const Json* items = msg.get("params") ? msg.get("params")->get("items") : nullptr;
            size_t cnt = (items && items->type == Json::Array) ? items->arr.size() : 1;
            for (size_t i = 0; i < cnt; ++i) arr.push(Json::object());
            resp["result"] = std::move(arr);
        } else resp["result"] = Json(nullptr);
        sendJsonMessage(resp);
        return;
    }
    if (methF) { LspEventEmitter cb; { std::lock_guard<std::mutex> lk(g_lsp.lifeMu); cb = g_lsp.emitter; } if (cb) cb(msg); }
}

void readerLoop(HANDLE hOutR) {
    std::string buf; buf.reserve(8192);
    char chunk[4096]; DWORD n = 0;
    while (ReadFile(hOutR, chunk, sizeof(chunk), &n, nullptr) && n > 0) {
        buf.append(chunk, n);
        for (;;) {
            auto sep = buf.find("\r\n\r\n"); if (sep == std::string::npos) break;
            size_t cl = parseContentLengthHeader(buf.substr(0, sep));
            if (cl == 0) { buf.erase(0, sep + 4); continue; }
            if (buf.size() < sep + 4 + cl) break;
            Json parsed;
            if (Json::parse(buf.substr(sep + 4, cl), parsed)) handleIncomingMessage(parsed);
            buf.erase(0, sep + 4 + cl);
        }
    }
    g_lsp.running.store(false); failAllPending("LSP server exited");
}

struct DetachedLsp { HANDLE hProcess = nullptr, hStdoutR = nullptr; std::thread reader; };

DetachedLsp detachLocked() {
    DetachedLsp out;
    g_lsp.running.store(false);
    if (g_lsp.hStdinW) {
        Json ex = Json::object(); ex["jsonrpc"] = "2.0"; ex["method"] = "exit"; ex["params"] = Json::object();
        std::lock_guard<std::mutex> wlk(g_lsp.writeMu);
        writeFrameLocked(ex.dump()); CloseHandle(g_lsp.hStdinW); g_lsp.hStdinW = nullptr;
    }
    if (g_lsp.hJob) { TerminateJobObject(g_lsp.hJob, 0); CloseHandle(g_lsp.hJob); g_lsp.hJob = nullptr; }
    out.hProcess = g_lsp.hProcess; g_lsp.hProcess = nullptr;
    out.hStdoutR = g_lsp.hStdoutR; g_lsp.hStdoutR = nullptr;
    if (out.hStdoutR) CancelIoEx(out.hStdoutR, nullptr);
    out.reader = std::move(g_lsp.readerThread);
    g_lsp.rootUri.clear(); g_lsp.emitter = nullptr;
    failAllPending("LSP shut down");
    return out;
}

void finishDetach(DetachedLsp& d) {
    if (d.hProcess) { WaitForSingleObject(d.hProcess, 1500); CloseHandle(d.hProcess); d.hProcess = nullptr; }
    if (d.reader.joinable()) d.reader.join();
    if (d.hStdoutR) { CloseHandle(d.hStdoutR); d.hStdoutR = nullptr; }
}

} // namespace

Json lspStatus(const TexToolchain& tc) {
    Json res = Json::object(); std::wstring exe = findTexlabBinary(tc);
    res["available"] = !exe.empty(); res["path"] = wideToUtf8(exe); res["running"] = g_lsp.running.load();
    std::lock_guard<std::mutex> lk(g_lsp.lifeMu); res["rootUri"] = g_lsp.rootUri;
    return res;
}

Json lspEnsureStarted(const TexToolchain& tc, const std::wstring& rootDir, LspEventEmitter emit) {
    Json res = Json::object(); std::wstring exe = findTexlabBinary(tc);
    if (exe.empty()) { res["ok"] = false; res["available"] = false; res["running"] = false; return res; }
    std::string desiredRoot = filePathToUri(rootDir);
    DetachedLsp prev;
    {
        std::lock_guard<std::mutex> lk(g_lsp.lifeMu);
        if (g_lsp.running.load() && g_lsp.hProcess && (desiredRoot.empty() || desiredRoot == g_lsp.rootUri)) {
            g_lsp.emitter = std::move(emit);
            res["ok"] = true; res["available"] = true; res["running"] = true; res["path"] = wideToUtf8(g_lsp.exePath); res["rootUri"] = g_lsp.rootUri;
            return res;
        }
        if (g_lsp.hProcess || g_lsp.readerThread.joinable()) prev = detachLocked();
    }
    finishDetach(prev);
    {
        std::lock_guard<std::mutex> lk(g_lsp.lifeMu);

        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        HANDLE hOutR = nullptr, hOutW = nullptr, hInR = nullptr, hInW = nullptr;
        if (!CreatePipe(&hOutR, &hOutW, &sa, 0) || !CreatePipe(&hInR, &hInW, &sa, 0)) {
            for (HANDLE h : {hOutR, hOutW, hInR, hInW}) if (h) CloseHandle(h);
            res["ok"] = false; res["available"] = true; res["error"] = "Failed creating LSP stdio pipes"; return res;
        }
        SetHandleInformation(hOutR, HANDLE_FLAG_INHERIT, 0); SetHandleInformation(hInW, HANDLE_FLAG_INHERIT, 0);
        HANDLE hErrNul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        HANDLE inheritList[3] = {hInR, hOutW, hErrNul != INVALID_HANDLE_VALUE ? hErrNul : hOutW};
        DWORD inheritCnt = (hErrNul != INVALID_HANDLE_VALUE) ? 3 : 2;
        STARTUPINFOEXW siex{}; siex.StartupInfo.cb = sizeof(siex);
        siex.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; siex.StartupInfo.wShowWindow = SW_HIDE;
        siex.StartupInfo.hStdInput = hInR; siex.StartupInfo.hStdOutput = hOutW; siex.StartupInfo.hStdError = inheritList[2];

        SIZE_T attrSize = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
        std::vector<char> attrBuf(attrSize);
        siex.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuf.data());
        bool attrOk = InitializeProcThreadAttributeList(siex.lpAttributeList, 1, 0, &attrSize) &&
                      UpdateProcThreadAttribute(siex.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritList, inheritCnt * sizeof(HANDLE), nullptr, nullptr);
        std::wstring cmd = L"\"" + exe + L"\""; PROCESS_INFORMATION pi{};
        BOOL created = CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, TRUE,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | (attrOk ? EXTENDED_STARTUPINFO_PRESENT : 0),
            nullptr, rootDir.empty() ? nullptr : rootDir.c_str(), &siex.StartupInfo, &pi);
        if (attrOk) DeleteProcThreadAttributeList(siex.lpAttributeList);
        CloseHandle(hOutW); CloseHandle(hInR); if (hErrNul != INVALID_HANDLE_VALUE) CloseHandle(hErrNul);
        if (!created) {
            CloseHandle(hOutR); CloseHandle(hInW);
            res["ok"] = false; res["available"] = true; res["error"] = "Failed starting texlab process"; return res;
        }
        HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
        bool jobOk = false;
        if (hJob) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{}; info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &info, sizeof(info));
            jobOk = AssignProcessToJobObject(hJob, pi.hProcess) != FALSE;
        }
        if (!jobOk) {
            TerminateProcess(pi.hProcess, 1); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
            if (hJob) CloseHandle(hJob);
            CloseHandle(hOutR); CloseHandle(hInW);
            res["ok"] = false; res["available"] = true; res["error"] = "Failed binding texlab to job object"; return res;
        }
        ResumeThread(pi.hThread); CloseHandle(pi.hThread);
        g_lsp.hProcess = pi.hProcess; g_lsp.hJob = hJob; g_lsp.hStdinW = hInW; g_lsp.hStdoutR = hOutR;
        g_lsp.exePath = exe; g_lsp.rootUri = desiredRoot; g_lsp.emitter = std::move(emit);
        g_lsp.running.store(true); g_lsp.readerThread = std::thread(readerLoop, hOutR);
    }

    Json initParams = Json::object(), ci = Json::object(), caps = Json::object(), td = Json::object(), sync = Json::object(), comp = Json::object(), cItem = Json::object();
    initParams["processId"] = (int)GetCurrentProcessId();
    initParams["rootUri"] = desiredRoot.empty() ? Json(nullptr) : Json(desiredRoot);
    ci["name"] = "TeXline"; ci["version"] = TEXLINE_VERSION_STR; initParams["clientInfo"] = std::move(ci);
    sync["didSave"] = true; td["synchronization"] = std::move(sync);
    cItem["snippetSupport"] = false; comp["completionItem"] = std::move(cItem); td["completion"] = std::move(comp);
    caps["textDocument"] = std::move(td); initParams["capabilities"] = std::move(caps);

    Json initResp = lspRequest("initialize", initParams, 5000);
    if (!initResp.get("ok") || !initResp.get("ok")->asBool()) {
        lspShutdown();
        res["ok"] = false; res["available"] = true; res["running"] = false;
        res["error"] = initResp.get("error") ? initResp.get("error")->asString() : "LSP initialize failed";
        return res;
    }
    lspNotify("initialized", Json::object());
    res["ok"] = true; res["available"] = true; res["running"] = true; res["path"] = wideToUtf8(exe); res["rootUri"] = desiredRoot;
    return res;
}

Json lspNotify(const std::string& method, const Json& params) {
    Json res = Json::object();
    if (!g_lsp.running.load()) { res["ok"] = false; res["error"] = "LSP not running"; return res; }
    Json msg = Json::object(); msg["jsonrpc"] = "2.0"; msg["method"] = method; msg["params"] = params;
    res["ok"] = sendJsonMessage(msg);
    return res;
}

Json lspRequest(const std::string& method, const Json& params, int timeoutMs) {
    Json res = Json::object();
    if (!g_lsp.running.load()) { res["ok"] = false; res["error"] = "LSP not running"; return res; }
    int64_t reqId = g_lsp.nextId.fetch_add(1);
    auto pending = std::make_shared<PendingLspReq>();
    { std::lock_guard<std::mutex> lk(g_lsp.pendingMu); g_lsp.pending[reqId] = pending; }
    Json msg = Json::object(); msg["jsonrpc"] = "2.0"; msg["id"] = reqId; msg["method"] = method; msg["params"] = params;
    if (!sendJsonMessage(msg)) {
        { std::lock_guard<std::mutex> lk(g_lsp.pendingMu); g_lsp.pending.erase(reqId); }
        res["ok"] = false; res["error"] = "Failed writing to LSP stdin"; return res;
    }
    std::unique_lock<std::mutex> rlk(pending->mu);
    if (!pending->cv.wait_for(rlk, std::chrono::milliseconds(std::max(200, std::min(timeoutMs, 15000))), [&]() { return pending->done; })) {
        std::lock_guard<std::mutex> plk(g_lsp.pendingMu); g_lsp.pending.erase(reqId);
        res["ok"] = false; res["error"] = "LSP request timed out"; return res;
    }
    res["ok"] = pending->ok;
    if (pending->ok) res["result"] = std::move(pending->result); else res["error"] = pending->error;
    return res;
}

void lspShutdown() {
    if (g_lsp.running.load()) lspRequest("shutdown", Json(nullptr), 600);
    DetachedLsp d;
    { std::lock_guard<std::mutex> lk(g_lsp.lifeMu); d = detachLocked(); }
    finishDetach(d);
}

} // namespace texline
