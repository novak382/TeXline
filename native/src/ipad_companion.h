#pragma once
#include <iphlpapi.h>
#include <dpapi.h>

#include "companion_server.h"

// Only drain() on the editor thread touches UI or persists a credential.
static constexpr UINT WM_APP_IPAD = WM_APP + 3;
class IpadCompanion {
    texline::NativeCompanionServer server;
    std::mutex mutex;
    std::queue<Json> pending;
    Json state = Json::object();
    std::string uri, presented;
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
public:
    ~IpadCompanion() { stop(); }
    void stop() {
        server.stop();
        std::lock_guard lock(mutex);
        pending = {};
        wipe(uri); presented.clear(); state = Json::object();
    }
    void pdfClosed() {
        server.pdfClosed();
        if (!presented.empty() && IsIconic(g_app.editorWin.hwnd) && !g_app.shuttingDown.load())
            ShowWindow(g_app.editorWin.hwnd, SW_RESTORE);
        presented.clear();
        state["pdf"] = "";
        if (server) emitEvent(g_app.editorWin, "ipad.state", state);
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
        if (op == "start" && !server) {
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
            texline::NativeCompanionServer::Options options;
            options.host = sArg(p, "host");
            options.file = sArg(p, "file");
            options.display = bArg(p, "display");
            options.remember = bArg(p, "remember");
            options.distDir = wideToUtf8((fs::path(g_app.exeDir) / L"dist").wstring());
            if (resume) options.token = token;
            wipe(token);
            auto fail = server.start(options, [this, hwnd = g_app.editorWin.hwnd](Json msg) {
                std::lock_guard lock(mutex);
                if (pending.size() >= 512) {
                    pending = {};
                    msg = Json::object(); msg["event"] = "exit";
                }
                pending.push(std::move(msg));
                PostMessageW(hwnd, WM_APP_IPAD, 0, 0);
            });
            if (options.token) wipe(*options.token);
            if (!fail.empty()) { stop(); state["error"] = fail; }
        }
        Json r = state;
        if (!server) {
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
        return server.inverse(*p);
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
                uri = std::move(msg["uri"].str); state["phase"] = "ready"; state["port"] = iArg(&msg, "port");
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
