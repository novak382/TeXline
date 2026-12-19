#pragma once
#include <iphlpapi.h>
#include <dpapi.h>

// Owned by the editor UI thread. The pipe reader only queues messages.
// Only this session's Node/TeX process tree is in the kill-on-close job.
static constexpr UINT WM_APP_IPAD = WM_APP + 3;
class IpadCompanion {
    HANDLE job = nullptr, process = nullptr, input = nullptr;
    std::thread reader;
    std::mutex mutex;
    std::queue<Json> pending;
    Json state = Json::object();
    std::string uri, presented;
    static void release(HANDLE& h) { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); h = nullptr; }
    // Never auto-pick WSL or a disconnected virtual interface over routed Wi-Fi.
    static Json addresses() {
        Json list = Json::array();
        std::vector<std::string> ranks[4];
        ULONG size = 0;
        if (GetAdaptersInfo(nullptr, &size) == ERROR_BUFFER_OVERFLOW) {
            std::vector<BYTE> data(size);
            auto adapters = reinterpret_cast<IP_ADAPTER_INFO*>(data.data());
            if (GetAdaptersInfo(adapters, &size) == NO_ERROR) {
                for (auto a = adapters; a; a = a->Next) {
                    MIB_IFROW row{};
                    row.dwIndex = a->Index;
                    if (GetIfEntry(&row) != NO_ERROR || row.dwOperStatus != IF_OPER_STATUS_OPERATIONAL) continue;
                    bool routed = std::string(a->GatewayList.IpAddress.String) != "0.0.0.0";
                    int rank = !routed ? 3 : a->Type == IF_TYPE_IEEE80211 ? 0 : a->Type == IF_TYPE_ETHERNET_CSMACD ? 1 : 2;
                    for (auto ip = &a->IpAddressList; ip; ip = ip->Next) {
                        int x, y;
                        if (sscanf(ip->IpAddress.String, "%d.%d", &x, &y) == 2 &&
                            (x == 10 || (x == 192 && y == 168) || (x == 172 && y >= 16 && y < 32) ||
                             (x == 169 && y == 254))) ranks[rank].push_back(ip->IpAddress.String);
                    }
                }
            }
        }
        for (const auto& rank : ranks) for (const auto& address : rank) list.push(address);
        list.push("127.0.0.1");
        return list;
    }

    // One prior pairing per local profile. DPAPI entropy binds it to the exact
    // selected file and host. Neither the project nor settings receive a token.
    static fs::path pairPath() { return fs::path(g_app.userDataDir) / L"ipad-pair.bin"; }
    static void wipe(std::string& text) {
        if (!text.empty()) SecureZeroMemory(text.data(), text.size());
        text.clear();
    }
    static bool pairing(const Json* request, bool save, std::string& token) {
        std::string file = sArg(request, "file"), host = sArg(request, "host");
        if (file.empty() || host.empty()) return false;
        auto tag = sha256Hex("TeXline-iPad-v1\n" + host + "\n" + file);
        DATA_BLOB entropy{(DWORD)tag.size(), (BYTE*)tag.data()}, output{};
        auto path = pairPath();
        std::string error;
        bool ok = false;
        if (save) {
            if (token.size() != 32) return false;
            DATA_BLOB plain{(DWORD)token.size(), (BYTE*)token.data()};
            if (!CryptProtectData(&plain, L"TeXline iPad", &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output)) return false;
            ok = writeFileUtf8Atomic(path.wstring(), std::string((char*)output.pbData, output.cbData), error);
        } else {
            std::error_code ec;
            if (fs::file_size(path, ec) > 4096 || ec) return false;
            std::ifstream stream(path, std::ios::binary);
            std::string bytes((std::istreambuf_iterator<char>(stream)), {});
            DATA_BLOB cipher{(DWORD)bytes.size(), (BYTE*)bytes.data()};
            if (bytes.empty() || !CryptUnprotectData(&cipher, nullptr, &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output)) return false;
            if (output.cbData == 32) { token.assign((char*)output.pbData, output.cbData); ok = true; }
        }
        SecureZeroMemory(output.pbData, output.cbData);
        LocalFree(output.pbData);
        return ok;
    }
    void savePairing() {
        if (!bArg(&state, "remember") || bArg(&state, "saved") || iArg(&state, "clients") < 1 || uri.empty()) return;
        auto pos = uri.find("&token=");
        if (pos == std::string::npos) return;
        std::string token = uri.substr(pos + 7, 32);
        state["saved"] = pairing(&state, true, token);
        wipe(token);
        if (!bArg(&state, "saved")) state["saveFailed"] = true;
    }
    static fs::path nodePath() {
        // The offline build pins its own runtime, even if Program Files has an older Node.
        const auto bundled = fs::path(g_app.exeDir) / L"runtime" / L"node.exe";
        std::error_code ec;
        if (fs::is_regular_file(bundled, ec)) return bundled;
        wchar_t folder[MAX_PATH]{};
        if (SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_PROGRAM_FILES, nullptr, 0, folder))) {
            auto node = fs::path(folder) / L"nodejs" / L"node.exe";
            if (fs::is_regular_file(node, ec)) return node;
        }
        // Never search the shared project, current directory or a shell.
        return bundled;
    }
    bool write(const Json& command) {
        auto line = command.dump() + "\n";
        DWORD sent = 0;
        bool ok = input && line.size() <= 16384 && WriteFile(input, line.data(), (DWORD)line.size(), &sent, nullptr) && sent == line.size();
        wipe(line);
        return ok;
    }
    void readPipe(HWND hwnd, HANDLE stream) {
        auto post = [&](Json msg) {
            std::lock_guard lock(mutex);
            if (pending.size() >= 512) {
                pending = {};
                msg = Json::object(); msg["event"] = "exit";
            }
            pending.push(std::move(msg));
            PostMessageW(hwnd, WM_APP_IPAD, 0, 0);
            return true;
        };
        std::string buffer;
        char chunk[4096];
        DWORD count;
        while (ReadFile(stream, chunk, sizeof(chunk), &count, nullptr) && count) {
            buffer.append(chunk, count);
            for (size_t end; (end = buffer.find('\n')) != std::string::npos;) {
                Json msg;
                if (Json::parse(buffer.substr(0, end), msg) && !post(std::move(msg))) break;
                buffer.erase(0, end + 1);
            }
            if (buffer.size() > 65536) break;
        }
        release(stream);
        Json end = Json::object(); end["event"] = "exit"; post(end);
    }
    std::string launch() {
        auto node = nodePath();
        auto script = fs::path(g_app.exeDir) / L"apple" / L"companion" / L"windows.mjs";
        std::error_code ec;
        if (!fs::is_regular_file(node, ec)) return "node";
        if (!fs::is_regular_file(script, ec)) return "missing";
        job = CreateJobObjectW(nullptr, nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return "failed";
        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        HANDLE in = nullptr, out = nullptr, stream = nullptr;
        HANDLE err = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);
        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        PROCESS_INFORMATION pi{};
        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
        std::vector<BYTE> buf(bytes);
        si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buf.data());
        if (err != INVALID_HANDLE_VALUE && CreatePipe(&in, &input, &sa, 32768) &&
            CreatePipe(&stream, &out, &sa, 32768) && SetHandleInformation(input, HANDLE_FLAG_INHERIT, 0) &&
            SetHandleInformation(stream, HANDLE_FLAG_INHERIT, 0) &&
            InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes)) {
            HANDLE handles[] = {in, out, err};
            si.StartupInfo.hStdInput = in; si.StartupInfo.hStdOutput = out; si.StartupInfo.hStdError = err;
            auto cmd = L"\"" + node.wstring() + L"\" \"" + script.wstring() + L"\"";
            if (UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), nullptr, nullptr))
                CreateProcessW(node.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                    CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr,
                    g_app.exeDir.c_str(), &si.StartupInfo, &pi);
            DeleteProcThreadAttributeList(si.lpAttributeList);
        }
        release(in); release(out); release(err);
        process = pi.hProcess;
        if (!process || !AssignProcessToJobObject(job, process) || ResumeThread(pi.hThread) == (DWORD)-1) {
            if (process) TerminateProcess(process, 1);
            release(pi.hThread); release(stream);
            return "failed";
        }
        release(pi.hThread);
        reader = std::thread(&IpadCompanion::readPipe, this, g_app.editorWin.hwnd, stream);
        return {};
    }
public:
    ~IpadCompanion() { stop(); }
    void stop() {
        release(input);
        if (process) WaitForSingleObject(process, 350);
        release(job); release(process);
        if (reader.joinable()) reader.join();
        std::lock_guard lock(mutex);
        pending = {};
        wipe(uri); presented.clear(); state = Json::object();
    }
    void pdfClosed() {
        if (!presented.empty() && IsIconic(g_app.editorWin.hwnd) && !g_app.shuttingDown.load())
            ShowWindow(g_app.editorWin.hwnd, SW_RESTORE);
        presented.clear();
        state["pdf"] = "";
        if (process) emitEvent(g_app.editorWin, "ipad.state", state);
    }
    Json control(const Json* p) {
        auto op = sArg(p, "op");
        if (op == "pair") { Json r = Json::object(); r["uri"] = uri; return r; }
        if (op == "only" && !presented.empty() && presented == g_app.activePdfPath &&
            g_app.pdfWin.hwnd && iArg(&state, "clients") > 0) {
            ensurePdfWindowCreated(true);
            cancelWindowAnim(g_app.editorWin);
            ShowWindow(g_app.editorWin.hwnd, SW_MINIMIZE);
        }
        if (op == "stop" || op == "forget") {
            stop();
            emitEvent(g_app.editorWin, "ipad.state", state);
        }
        if (op == "forget") {
            std::error_code ec;
            fs::remove(pairPath(), ec);
            if (ec) state["error"] = "forget";
        }
        if (op == "start" && !process) {
            if (!g_app.verifyDir.empty() && sArg(p, "host") != "127.0.0.1") return Json::object();
            state = Json::object();
            state["file"] = sArg(p, "file"); state["host"] = sArg(p, "host");
            state["display"] = bArg(p, "display"); state["phase"] = "starting";
            state["remember"] = bArg(p, "remember");
            std::string token;
            bool resume = bArg(p, "resume");
            if (resume && !pairing(p, false, token)) {
                stop(); state["error"] = "expired"; return state;
            }
            state["saved"] = resume;
            Json cmd = state; cmd["op"] = "start";
            if (resume) cmd["token"] = token;
            wipe(token);
            auto fail = launch();
            if (!fail.empty() || !write(cmd)) { stop(); state["error"] = fail.empty() ? "failed" : fail; }
            if (resume) wipe(cmd["token"].str);
        }
        Json r = state;
        if (!process) {
            r["hosts"] = addresses();
            if (!g_app.verifyDir.empty()) {
                auto& hosts = r["hosts"];
                r["preferredAddress"] = hosts.arr.front();
                hosts = Json::array();
                hosts.push("127.0.0.1");
            }
            std::error_code ec;
            r["hasPair"] = fs::is_regular_file(pairPath(), ec);
            if (op == "status" && bArg(&r, "hasPair")) {
                std::string token;
                r["saved"] = pairing(p, false, token);
                wipe(token);
            }
        }
        return r;
    }
    bool inverse(const Json* p) {
        if (presented.empty() || presented != sArg(p, "pdfPath") || presented != g_app.activePdfPath ||
            iArg(&state, "clients") <= 0) return false;
        Json cmd = *p; cmd["op"] = "inverse";
        return write(cmd);
    }
    void drain() {
        for (;;) {
            Json msg;
            {
                std::lock_guard lock(mutex);
                if (pending.empty()) return;
                msg = std::move(pending.front()); pending.pop();
            }
            auto event = sArg(&msg, "event");
            if (event == "ready") {
                uri = sArg(&msg, "uri"); state["phase"] = "ready"; state["port"] = iArg(&msg, "port");
            } else if (event == "clients") {
                state["clients"] = iArg(&msg, "count");
                if (!iArg(&state, "clients")) { presented.clear(); state["pdf"] = ""; }
            } else if (event == "error" || event == "exit") {
                auto code = sArg(&msg, "code", "failed");
                stop(); state["error"] = code;
            } else if (event == "review") {
                emitEvent(g_app.editorWin, "ipad.review", msg); continue;
            } else if (event == "miss") {
                emitEvent(g_app.pdfWin, "ipad.miss", Json::object()); continue;
            } else if (event == "pdf.load" && bArg(&state, "display")) {
                presented = sArg(&msg, "pdfPath");
                g_app.activePdfPath = presented; g_app.activePdfTitle = sArg(&msg, "title");
                Json meta = Json::object(); meta["isSyncDoc"] = false; meta["activeSource"] = "local";
                meta["localPdfPath"] = presented; meta["syncPdfPath"] = ""; meta["pendingPublish"] = false;
                g_app.pendingPdfSyncMeta = meta; g_app.hasPendingPdfSyncMeta = true;
                g_app.hasPendingForwardSync = false;
                ensurePdfWindowCreated(false);
                if (g_app.pdfWin.ready) {
                    msg["syncMeta"] = meta; g_app.hasPendingPdfSyncMeta = false;
                    emitEvent(g_app.pdfWin, "pdf.load", msg);
                }
                state["pdf"] = presented;
            } else if (event == "pdf.highlightSync" && !presented.empty() && presented == g_app.activePdfPath) {
                ensurePdfWindowCreated(false);
                if (g_app.pdfWin.ready) emitEvent(g_app.pdfWin, "pdf.highlightSync", msg);
                else { g_app.pendingForwardSync = msg; g_app.hasPendingForwardSync = true; }
                continue;
            } else if ((event == "compile.state" || event == "compile.phase") && !presented.empty() && presented == g_app.activePdfPath) {
                if (g_app.pdfWin.ready) emitEvent(g_app.pdfWin, event, msg);
                continue;
            } else continue;
            savePairing();
            emitEvent(g_app.editorWin, "ipad.state", state);
        }
    }
};
static IpadCompanion g_ipad;
