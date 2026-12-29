#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <windows.h>
#include <shlobj.h>
#include <windowsx.h>
#include <initguid.h>
#include <objbase.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <shellapi.h>
#include <dwmapi.h>
#include <bcrypt.h>
#include <zlib.h>
#include <string_view>

#include "WebView2.h"
#include "json.h"
#include "tex_engine.h"
#include "extra_ops.h"
#include "history_preview.h"
#include "version_gen.h"
#include "theme_gen.h"
#include "credential_store.h"
#include "agent_engine.h"
#include "lsp_client.h"
#include "local_agent_control.h"
#include "../reader/web_reader.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <functional>
#include <future>
#include <mutex>
#include <queue>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace fs = std::filesystem;
using namespace texline;

static constexpr UINT WM_APP_POST_JS = WM_APP + 1;
static constexpr UINT WM_APP_CHECK_DISPLAY = WM_APP + 2;
static constexpr UINT_PTR TXL_WIN_ANIM_TIMER = 0x544C;
static constexpr UINT_PTR TXL_EMPTY_TIMER = 0x544E;
static constexpr UINT_PTR TXL_MINIMIZED_TIMER = 0x544D;
static constexpr ULONG_PTR TXL_COPYDATA_OPEN = 0x54584C32;
static constexpr DWORD DWMWA_IMMERSIVE_DARK_VAL = 20, DWMWA_CORNER_PREF = 33, DWMWA_CAPTION_COLOR_VAL = 35, DWMWCP_ROUND_VAL = 2;

using CreateWebView2EnvWithOptionsFn = HRESULT(STDAPICALLTYPE*)(
    PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);

template <typename Interface, typename... Args>
class ComHandler final : public Interface {
public:
    using Callback = std::function<HRESULT(Args...)>;
    ComHandler(REFIID iid, Callback cb) : m_iid(iid), m_cb(std::move(cb)) {}
    ULONG STDMETHODCALLTYPE AddRef() override { return ++m_ref; }
    ULONG STDMETHODCALLTYPE Release() override { ULONG r = --m_ref; if (r == 0) delete this; return r; }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == m_iid) { *ppv = static_cast<Interface*>(this); AddRef(); return S_OK; }
        *ppv = nullptr; return E_NOINTERFACE;
    }
    HRESULT STDMETHODCALLTYPE Invoke(Args... args) override { return m_cb ? m_cb(args...) : S_OK; }
private:
    std::atomic<ULONG> m_ref{1}; IID m_iid; Callback m_cb;
};

struct WindowAnim {
    bool active = false;
    RECT startRc{};
    RECT endRc{};
    bool maximizeAfter = false;
    LARGE_INTEGER startQpc{};
    double durationMs = 280.0;
};

struct WindowSlot {
    std::string role;
    HWND hwnd = nullptr;
    ICoreWebView2Controller* controller = nullptr;
    ICoreWebView2* webview = nullptr;
    std::atomic<bool> ready{false};
    std::atomic<uint64_t> generation{0};
    bool isFullscreen = false, forceClose = false;
    bool minimized = false, lowMemoryTarget = false, emptyEditor = true;
    RECT lastBounds{};
    int lastChromeState = -1;
    COLORREF startColor = RGB(255, 255, 255);
    WINDOWPLACEMENT prevPlacement{sizeof(WINDOWPLACEMENT)};
    DWORD prevStyle = 0;
    WindowAnim anim;
    std::mutex queueMutex;
    std::queue<std::string> jsQueue;
};

struct FileWatcher {
    std::mutex mu; std::thread worker;
    HANDLE stopEvent = nullptr, dirHandle = INVALID_HANDLE_VALUE;

    void stop() {
        HANDLE hStop = nullptr, hDir = INVALID_HANDLE_VALUE; std::thread th;
        { std::lock_guard<std::mutex> lk(mu); hStop = stopEvent; hDir = dirHandle; if (worker.joinable()) th = std::move(worker); }
        if (hStop) SetEvent(hStop);
        if (hDir != INVALID_HANDLE_VALUE) CancelIoEx(hDir, nullptr);
        if (th.joinable()) th.join();
        std::lock_guard<std::mutex> lk(mu);
        if (stopEvent) { CloseHandle(stopEvent); stopEvent = nullptr; }
        if (dirHandle != INVALID_HANDLE_VALUE) { CloseHandle(dirHandle); dirHandle = INVALID_HANDLE_VALUE; }
    }

    void watch(const std::wstring& fullPath, std::function<void(const std::wstring&, const WIN32_FILE_ATTRIBUTE_DATA*)> onChange,
               bool isSyncFolder = false, std::function<void(const std::wstring&)> onConflict = nullptr) {
        stop();
        if (fullPath.empty()) return;
        fs::path p(fullPath); std::wstring dir = p.parent_path().wstring(), fname = p.filename().wstring();
        std::wstring stem = p.stem().wstring(), ext = p.extension().wstring();
        if (dir.empty() || fname.empty()) return;
        HANDLE hDir = CreateFileW(dir.c_str(), FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                  nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr);
        if (hDir == INVALID_HANDLE_VALUE) return;
        HANDLE hStop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (!hStop) { CloseHandle(hDir); return; }
        std::lock_guard<std::mutex> lk(mu);
        stopEvent = hStop; dirHandle = hDir;
        worker = std::thread([hDir, hStop, dir, fname, stem, ext, fullPath, isSyncFolder, cb = std::move(onChange), ccb = std::move(onConflict)]() {
            HANDLE ioEv = CreateEventW(nullptr, TRUE, FALSE, nullptr); if (!ioEv) return;
            alignas(DWORD) unsigned char buf[16384];
            auto sameMeta = [](const WIN32_FILE_ATTRIBUTE_DATA& a, const WIN32_FILE_ATTRIBUTE_DATA& b) {
                return a.nFileSizeHigh == b.nFileSizeHigh && a.nFileSizeLow == b.nFileSizeLow &&
                       a.ftLastWriteTime.dwHighDateTime == b.ftLastWriteTime.dwHighDateTime &&
                       a.ftLastWriteTime.dwLowDateTime == b.ftLastWriteTime.dwLowDateTime;
            };
            auto waitStable = [&](const std::wstring& targetPath, WIN32_FILE_ATTRIBUTE_DATA& outMeta, bool& outHasMeta) -> bool {
                outMeta = WIN32_FILE_ATTRIBUTE_DATA{};
                outHasMeta = false;
                DWORD baseDelay = isSyncFolder ? 220 : 95;
                if (WaitForSingleObject(hStop, baseDelay) == WAIT_OBJECT_0) return false;
                WIN32_FILE_ATTRIBUTE_DATA prev{};
                bool hasPrev = GetFileAttributesExW(targetPath.c_str(), GetFileExInfoStandard, &prev) != FALSE;
                if (!isSyncFolder) {
                    outMeta = prev; outHasMeta = hasPrev;
                    return true;
                }
                for (int tries = 0; tries < 6; ++tries) {
                    if (WaitForSingleObject(hStop, 120) == WAIT_OBJECT_0) return false;
                    WIN32_FILE_ATTRIBUTE_DATA cur{};
                    bool hasCur = GetFileAttributesExW(targetPath.c_str(), GetFileExInfoStandard, &cur) != FALSE;
                    if (hasPrev && hasCur && sameMeta(prev, cur)) {
                        outMeta = cur; outHasMeta = true;
                        return true;
                    }
                    prev = cur; hasPrev = hasCur;
                }
                outMeta = prev; outHasMeta = hasPrev;
                return hasPrev;
            };
            bool hasLastNotified = false;
            WIN32_FILE_ATTRIBUTE_DATA lastNotifiedMeta{};
            ULONGLONG lastNotifyTick = 0;
            auto emitWatchedIfChanged = [&]() -> bool {
                WIN32_FILE_ATTRIBUTE_DATA curMeta{};
                bool hasCurMeta = false;
                if (!waitStable(fullPath, curMeta, hasCurMeta)) return false;
                ULONGLONG nowTick = GetTickCount64();
                // Coalesce burst trailing OS notifications for the exact same write within 250ms
                if (hasCurMeta && hasLastNotified && (nowTick - lastNotifyTick) <= 250ULL && sameMeta(curMeta, lastNotifiedMeta)) {
                    return true;
                }
                hasLastNotified = hasCurMeta;
                if (hasCurMeta) lastNotifiedMeta = curMeta;
                lastNotifyTick = nowTick;
                cb(fullPath, hasCurMeta ? &curMeta : nullptr);
                return true;
            };
            for (;;) {
                ResetEvent(ioEv); OVERLAPPED ov{}; ov.hEvent = ioEv; DWORD bytes = 0;
                if (!ReadDirectoryChangesW(hDir, buf, sizeof(buf), FALSE, FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_SIZE, &bytes, &ov, nullptr) && GetLastError() != ERROR_IO_PENDING) break;
                HANDLE hs[2] = {hStop, ioEv};
                if (WaitForMultipleObjects(2, hs, FALSE, INFINITE) != WAIT_OBJECT_0 + 1) { CancelIoEx(hDir, &ov); DWORD d = 0; GetOverlappedResult(hDir, &ov, &d, TRUE); break; }
                DWORD xfer = 0;
                if (!GetOverlappedResult(hDir, &ov, &xfer, FALSE)) { if (WaitForSingleObject(hStop, 0) == WAIT_OBJECT_0) break; continue; }
                if (xfer == 0) {
                    // Kernel notification buffer overflowed: perform a one-shot rescan of the watched file
                    if (WaitForSingleObject(hStop, 0) == WAIT_OBJECT_0) break;
                    if (!emitWatchedIfChanged()) break;
                    continue;
                }
                bool hit = false;
                std::wstring conflictHit;
                for (size_t off = 0, hdr = offsetof(FILE_NOTIFY_INFORMATION, FileName); off + hdr <= xfer && (off % alignof(DWORD)) == 0; ) {
                    auto* fni = reinterpret_cast<FILE_NOTIFY_INFORMATION*>(buf + off);
                    bool actOk = (fni->Action == FILE_ACTION_MODIFIED || fni->Action == FILE_ACTION_ADDED || fni->Action == FILE_ACTION_RENAMED_NEW_NAME);
                    if (actOk && fni->FileNameLength <= xfer - (off + hdr) && (fni->FileNameLength % sizeof(wchar_t)) == 0) {
                        const size_t nameLen = fni->FileNameLength / sizeof(wchar_t);
                        if (!hit && nameLen == fname.size() && _wcsnicmp(fni->FileName, fname.c_str(), nameLen) == 0) {
                            hit = true;
                        } else if (ccb && conflictHit.empty() && nameLen > stem.size()) {
                            std::wstring orig(fni->FileName, nameLen);
                            if (isConflictCopyForStem(orig, stem, ext)) {
                                conflictHit = (fs::path(dir) / orig).wstring();
                            }
                        }
                    }
                    if (!fni->NextEntryOffset || fni->NextEntryOffset > xfer - off) break;
                    off += fni->NextEntryOffset;
                }
                if (hit) { if (!emitWatchedIfChanged()) break; }
                if (!conflictHit.empty() && ccb) {
                    WIN32_FILE_ATTRIBUTE_DATA cMeta{}; bool cHas = false;
                    if (!waitStable(conflictHit, cMeta, cHas)) break;
                    ccb(conflictHit);
                }
            }
            CloseHandle(ioEv);
        });
    }
};

// One optional subtree stream for the indexed sources of the open map.
// FileWatcher::stop owns the event, cancellation, worker join and handles.
struct DependencyWatcher : FileWatcher {
    std::wstring owner, root;
    std::vector<std::wstring> names;

    static bool valid(const std::wstring& path) {
        if (path.size() <= 3 || path.size() > 4096 ||
            !((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) ||
            path[1] != L':' || path[2] != L'\\' || path.find(L'\0') != path.npos ||
            path.find_first_of(L":*?\"<>|", 2) != path.npos) return false;
        for (size_t i = 3; i <= path.size();) {
            const auto next = path.find(L'\\', i);
            const size_t end = next == path.npos ? path.size() : next;
            if (end == i || path[end - 1] == L'.' || path[end - 1] == L' ') return false;
            i = end + 1;
        }
        return true;
    }

    static bool below(const std::wstring& path, const std::wstring& base) {
        return path.size() > base.size() && path[base.size()] == L'\\' &&
               !_wcsnicmp(path.c_str(), base.c_str(), base.size());
    }

    static bool plainPath(const std::wstring& path, bool directory) {
        for (size_t i = 3; ; ) {
            const size_t sep = path.find(L'\\', i);
            const auto flags = GetFileAttributesW(path.substr(0, sep).c_str());
            if (flags == INVALID_FILE_ATTRIBUTES) {
                auto code = GetLastError();
                return !directory && (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND);
            }
            if (flags & FILE_ATTRIBUTE_REPARSE_POINT) return false;
            if (sep == path.npos) return !!(flags & FILE_ATTRIBUTE_DIRECTORY) == directory;
            if (!(flags & FILE_ATTRIBUTE_DIRECTORY)) return false;
            i = sep + 1;
        }
    }

    void reset() {
        stop();
        root.clear();
        names = {};
    }

    bool configure(std::wstring base, const Json& files,
                   std::function<void(const std::wstring&)> report) {
        if (files.type != Json::Array || files.arr.size() > 192) { reset(); return false; }
        if (files.arr.empty()) { reset(); return true; }
        std::replace(base.begin(), base.end(), L'/', L'\\');
        while (!base.empty() && base.back() == L'\\') base.pop_back();
        if (!valid(base) || !valid(owner) || !below(owner, base) ||
            !plainPath(base, true) || !plainPath(owner, false)) { reset(); return false; }
        std::vector<std::wstring> next;
        for (const auto& item : files.arr) {
            auto path = utf8ToWide(item.asString());
            std::replace(path.begin(), path.end(), L'/', L'\\');
            if (!valid(path) || !below(path, base) || !_wcsicmp(path.c_str(), owner.c_str())) continue;
            const auto ext = fs::path(path).extension().wstring();
            if (_wcsicmp(ext.c_str(), L".tex") && _wcsicmp(ext.c_str(), L".ltx") &&
                _wcsicmp(ext.c_str(), L".latex") && _wcsicmp(ext.c_str(), L".bib")) continue;
            next.emplace_back(path.substr(base.size() + 1));
        }
        std::sort(next.begin(), next.end());
        next.erase(std::unique(next.begin(), next.end()), next.end());
        if (next.empty()) { reset(); return false; }
        if (root == base && names == next) return true;
        reset();
        HANDLE dir = CreateFileW(base.c_str(), FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OVERLAPPED, nullptr);
        if (dir == INVALID_HANDLE_VALUE) return false;
        BY_HANDLE_FILE_INFORMATION info{};
        std::wstring canonical(32768, 0);
        DWORD len = GetFinalPathNameByHandleW(dir, canonical.data(), DWORD(canonical.size()), FILE_NAME_NORMALIZED);
        if (!len || len >= canonical.size() || _wcsicmp(canonical.c_str(), (L"\\\\?\\" + base).c_str()) ||
            !GetFileInformationByHandle(dir, &info) || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
            CloseHandle(dir);
            return false;
        }
        HANDLE quit = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        HANDLE io = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (!quit || !io) {
            if (quit) CloseHandle(quit);
            if (io) CloseHandle(io);
            CloseHandle(dir);
            return false;
        }
        stopEvent = quit;
        dirHandle = dir;
        root = std::move(base);
        names = std::move(next);
        worker = std::thread([this, quit, io, dir, report = std::move(report)] {
            HANDLE handles[] = {quit, io};
            alignas(DWORD) unsigned char bytes[16384];
            constexpr DWORD filter = FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_FILE_NAME |
                                     FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_SIZE;
            for (;;) {
                ResetEvent(io);
                OVERLAPPED ov{}; ov.hEvent = io;
                if (!ReadDirectoryChangesW(dir, bytes, sizeof bytes, TRUE, filter, nullptr, &ov, nullptr) &&
                    GetLastError() != ERROR_IO_PENDING) break;
                DWORD n = 0;
                if (WaitForMultipleObjects(2, handles, FALSE, INFINITE) != WAIT_OBJECT_0 + 1) {
                    CancelIoEx(dir, &ov);
                    GetOverlappedResult(dir, &ov, &n, TRUE);
                    break;
                }
                if (!GetOverlappedResult(dir, &ov, &n, FALSE)) {
                    if (GetLastError() != ERROR_NOTIFY_ENUM_DIR) break;
                    n = 0;
                }
                bool hits[192]{};
                bool any = false;
                constexpr size_t hdr = offsetof(FILE_NOTIFY_INFORMATION, FileName);
                for (size_t off = 0; off + hdr <= n && off % alignof(DWORD) == 0; ) {
                    auto* fn = reinterpret_cast<FILE_NOTIFY_INFORMATION*>(bytes + off);
                    if (fn->FileNameLength > n - off - hdr || fn->FileNameLength % sizeof(wchar_t)) break;
                    const size_t count = fn->FileNameLength / sizeof(wchar_t);
                    for (size_t i = 0; i < names.size(); ++i) {
                        const auto& file = names[i];
                        if (file.size() < count || hits[i]) continue;
                        if (file.size() > count && (file[count] != L'\\' || fn->Action == FILE_ACTION_MODIFIED)) continue;
                        if (!_wcsnicmp(file.c_str(), fn->FileName, count)) hits[i] = any = true;
                    }
                    if (fn->NextEntryOffset < hdr || fn->NextEntryOffset > n - off) break;
                    off += fn->NextEntryOffset;
                }
                if (n && !any) continue;
                if (WaitForSingleObject(quit, 95) == WAIT_OBJECT_0) break;
                if (!n) report(L""); // Overflow invalidates the index once, without polling.
                else for (size_t i = 0; i < names.size(); ++i) {
                    if (!hits[i]) continue;
                    const auto path = root + L"\\" + names[i];
                    if (plainPath(path, false)) report(path);
                }
            }
            CloseHandle(io);
        });
        return true;
    }
};

struct PreloadData { Json settings = Json::object(); bool hasInitialDoc = false; Json initialDoc; };

struct AppState {
    HINSTANCE hInstance = nullptr; HBRUSH bgBrush = nullptr; HWND ipcHwnd = nullptr;
    HICON hIconBig = nullptr, hIconSmall = nullptr;
    ICoreWebView2Environment* env = nullptr; ULONGLONG startTickMs = 0;
    WindowSlot editorWin{"editor"}, pdfWin{"pdf"}, mapWin{"map"};
    RECT mapBounds{}; // Session only. Closing the map never writes user settings.
    bool mapHandshake = false;
    FileWatcher fileWatcher, pdfWatcher;
    DependencyWatcher dependencies;
    std::wstring exeDir, distDir, userDataDir, settingsPath, initialFile, verifyDir, ipcName;
    bool allowCapture = false, hasPendingPdfRestore = false, hasPendingForwardSync = false, hasPendingPdfSyncMeta = false, toolsReady = false, preloadConsumed = false;
    std::string activePdfPath, activePdfTitle;
    Json pendingPdfRestore, pendingForwardSync, pendingPdfSyncMeta;
    std::vector<std::pair<std::string, double>> pendingOpenFiles;
    std::mutex toolsMutex; std::condition_variable toolsCv;
    std::thread toolsThread;
    std::atomic<bool> shuttingDown{false};
    std::mutex slotHwndMu, rpcDrainMu;
    std::condition_variable rpcDrainCv;
    std::atomic<int> activeRpcWorkers{0};
    std::atomic<bool> pdfWatcherTargetsEditor{false};
    HANDLE singleInstanceMutex = nullptr;
    TexToolchain texTools; CompileManager compiler; PreviewManager previews;
    std::shared_ptr<HistoryPreview> history;
    std::future<PreloadData> preloadFuture; PreloadData preloadCached;
} g_app;

static std::mutex g_settingsMu;

static std::wstring profileIpcName(std::wstring low) {
    std::error_code ec;
    if (!low.empty()) { auto abs = fs::absolute(fs::path(low), ec); if (!ec) low = abs.lexically_normal().wstring(); }
    std::replace(low.begin(), low.end(), L'/', L'\\');
    std::transform(low.begin(), low.end(), low.begin(), ::towlower);
    while (!low.empty() && low.back() == L'\\') low.pop_back();
    uint64_t h = 14695981039346656037ULL;
    for (wchar_t c : low) { h ^= (uint64_t)c; h *= 1099511628211ULL; }
    wchar_t buf[32]{}; swprintf(buf, std::size(buf), L"TXL2IPC_%016llx", (unsigned long long)h);
    return buf;
}

static TexToolchain snapshotTexTools() {
    std::unique_lock<std::mutex> lk(g_app.toolsMutex);
    g_app.toolsCv.wait(lk, []() { return g_app.toolsReady; });
    return g_app.texTools;
}

static Json texToolsFlagsJson(const TexToolchain& t) {
    Json j = Json::object();
    j["pdflatex"] = !t.pdflatex.empty(); j["xelatex"] = !t.xelatex.empty();
    j["lualatex"] = !t.lualatex.empty(); j["latexmk"] = !t.latexmk.empty(); j["synctex"] = !t.synctex.empty();
    return j;
}

static bool isSafeStoreRelPath(const std::string& rel) {
    return !rel.empty() && rel.size() <= 180 && rel[0] != '/' && rel[0] != '\\' &&
           rel.find("..") == std::string::npos && rel.find(':') == std::string::npos && !fs::path(utf8ToWide(rel)).is_absolute();
}

static bool isPathReparse(const fs::path& p) {
    DWORD a = GetFileAttributesW(p.c_str());
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
}

static bool resolveSafeStorePath(const std::wstring& userDataDir, const std::string& rel, fs::path& outPath) {
    if (!isSafeStoreRelPath(rel)) return false;
    std::error_code ec;
    fs::path root = fs::path(userDataDir) / L"store";
    if (fs::exists(userDataDir, ec) && isPathReparse(userDataDir)) return false;
    if (fs::exists(root, ec) && isPathReparse(root)) return false;
    fs::path cur = root;
    for (size_t pos = 0; pos <= rel.size(); ) {
        auto sep = rel.find_first_of("/\\", pos);
        std::string seg = (sep == std::string::npos) ? rel.substr(pos) : rel.substr(pos, sep - pos);
        if (seg.empty() || seg == "." || seg == "..") return false;
        cur /= utf8ToWide(seg);
        if (fs::exists(cur, ec) && isPathReparse(cur)) return false;
        if (sep == std::string::npos) break;
        pos = sep + 1;
    }
    outPath = std::move(cur);
    return true;
}

static bool isEnUiFromSettings() {
    std::lock_guard<std::mutex> lk(g_settingsMu);
    const Json* v = g_app.preloadCached.settings.get("language");
    return v && v->asString() == "en";
}

static bool isRemoteCompileEnabledInSettings() {
    std::lock_guard<std::mutex> lk(g_settingsMu);
    const Json* ext = g_app.preloadCached.settings.get("enabledExtensions");
    if (!ext || ext->type != Json::Object) return false;
    const Json* v = ext->get("remoteCompile");
    return v && v->asBool(false);
}

static bool isSyncDirFromSettings(const std::wstring& path) {
    if (path.empty()) return false;
    std::vector<std::wstring> customDirs;
    {
        std::lock_guard<std::mutex> lk(g_settingsMu);
        const Json* cd = g_app.preloadCached.settings.get("syncCustomDirs");
        if (cd && cd->type == Json::Array) {
            for (const auto& it : cd->arr) {
                std::string s = it.asString();
                if (!s.empty()) customDirs.push_back(utf8ToWide(s));
            }
        }
    }
    Json info = detectSyncFolderInfo(path, customDirs);
    return info.get("isSync") && info.get("isSync")->asBool();
}

static void enqueueJs(WindowSlot& s, std::string js, uint64_t expectedGen = 0) {
    if (g_app.shuttingDown.load()) return;
    HWND target = nullptr;
    {
        std::lock_guard<std::mutex> hlk(g_app.slotHwndMu);
        if (g_app.shuttingDown.load() || !s.hwnd) return;
        if (expectedGen && s.generation.load() != expectedGen) return;
        target = s.hwnd;
        std::lock_guard<std::mutex> lk(s.queueMutex);
        s.jsQueue.push(std::move(js));
    }
    PostMessageW(target, WM_APP_POST_JS, 0, 0);
}
static void emitEvent(WindowSlot& s, const std::string& name, Json data) {
    Json m = Json::object(); m["event"] = name; m["data"] = std::move(data); enqueueJs(s, m.dump());
}
static void emitEventAll(const std::string& name, const Json& data) { emitEvent(g_app.editorWin, name, data); emitEvent(g_app.pdfWin, name, data); }
static void sendResponse(WindowSlot& s, const Json& id, const Json& res, uint64_t expectedGen = 0) { Json m = Json::object(); m["id"] = id; m["result"] = res; enqueueJs(s, m.dump(), expectedGen); }
static void sendError(WindowSlot& s, const Json& id, const std::string& err, uint64_t expectedGen = 0) { Json m = Json::object(); m["id"] = id; m["error"] = err; enqueueJs(s, m.dump(), expectedGen); }

static std::string sArg(const Json* p, const char* k, const std::string& d = "") { return (p && p->get(k)) ? p->get(k)->asString(d) : d; }
static std::wstring wArg(const Json* p, const char* k, const std::string& d = "") { return utf8ToWide(sArg(p, k, d)); }
static int iArg(const Json* p, const char* k, int d = 0) { return (p && p->get(k)) ? p->get(k)->asInt(d) : d; }
static double nArg(const Json* p, const char* k, double d = 0.0) { return (p && p->get(k)) ? p->get(k)->asNumber(d) : d; }
static bool bArg(const Json* p, const char* k, bool d = false) { return (p && p->get(k)) ? p->get(k)->asBool(d) : d; }
template <typename Fn> static void runAsyncRpc(WindowSlot& s, const Json& id, Fn&& fn) {
    if (g_app.shuttingDown.load()) return;
    WindowSlot* sp = &s;
    uint64_t gen = s.generation.load();
    g_app.activeRpcWorkers.fetch_add(1);
    std::thread([sp, id, gen, fn = std::forward<Fn>(fn)]() mutable {
        Json res = fn();
        if (!g_app.shuttingDown.load()) sendResponse(*sp, id, res, gen);
        if (g_app.activeRpcWorkers.fetch_sub(1) == 1) {
            std::lock_guard<std::mutex> lk(g_app.rpcDrainMu);
            g_app.rpcDrainCv.notify_all();
        }
    }).detach();
}

static std::string urlDecode(const std::string& s) {
    auto hx = [](char c) { return (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : -1; };
    std::string out; out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '%' && i + 2 < s.size() && hx(s[i+1]) >= 0 && hx(s[i+2]) >= 0) { out.push_back((char)((hx(s[i+1]) << 4) | hx(s[i+2]))); i += 2; }
        else out.push_back(s[i] == '+' ? ' ' : s[i]);
    }
    return out;
}

// Reject malformed Unicode and UTF-16/binary input before the JSON/WebView
// conversion can replace unknown bytes with U+FFFD and make that loss permanent.
static bool sourceUtf8(const std::string& bytes) {
    return bytes.empty() || (bytes.size() <= 0x7fffffffU && bytes.find('\0') == std::string::npos &&
        MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes.data(), (int)bytes.size(), nullptr, 0) > 0);
}

static bool readFileUtf8(const std::wstring& path, std::string& out, std::string& err, bool* hasBomOut = nullptr, std::string* rawHashOut = nullptr,
                         WIN32_FILE_ATTRIBUTE_DATA* statOut = nullptr, bool* hasStatOut = nullptr,
                         HANDLE ownedFile = INVALID_HANDLE_VALUE) {
    constexpr uint64_t kMaxTextBytes = 32ULL * 1024ULL * 1024ULL;
    if (hasStatOut) *hasStatOut = false;
    HANDLE h = ownedFile != INVALID_HANDLE_VALUE ? ownedFile : CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (h == INVALID_HANDLE_VALUE) { err = "Cannot open file for reading"; return false; }
    BY_HANDLE_FILE_INFORMATION bhfi{};
    if (!GetFileInformationByHandle(h, &bhfi)) { CloseHandle(h); err = "Cannot open file for reading"; return false; }
    uint64_t rawSize = (uint64_t(bhfi.nFileSizeHigh) << 32) | bhfi.nFileSizeLow;
    if (rawSize > kMaxTextBytes) { CloseHandle(h); err = "File exceeds 32 MiB text read limit"; return false; }
    if (statOut) {
        statOut->dwFileAttributes = bhfi.dwFileAttributes;
        statOut->ftCreationTime = bhfi.ftCreationTime;
        statOut->ftLastAccessTime = bhfi.ftLastAccessTime;
        statOut->ftLastWriteTime = bhfi.ftLastWriteTime;
        statOut->nFileSizeHigh = bhfi.nFileSizeHigh;
        statOut->nFileSizeLow = bhfi.nFileSizeLow;
        if (hasStatOut) *hasStatOut = true;
    }
    size_t expected = (size_t)rawSize;
    std::string buf;
    buf.resize(expected);
    size_t total = 0;
    while (total < expected) {
        DWORD rd = 0, chunk = (DWORD)std::min<size_t>(expected - total, 1024 * 1024);
        if (!ReadFile(h, buf.data() + total, chunk, &rd, nullptr)) { CloseHandle(h); err = "Cannot open file for reading"; return false; }
        if (rd == 0) break;
        total += rd;
    }
    // A short read or a failed EOF probe must never become an editable prefix.
    char tail = 0;
    DWORD extra = 0;
    const bool complete = total == expected && ReadFile(h, &tail, 1, &extra, nullptr) && !extra;
    CloseHandle(h);
    if (!complete) { err = "TEXLINE_SOURCE_INCOMPLETE"; return false; }
    if (!sourceUtf8(buf)) { err = "TEXLINE_SOURCE_ENCODING"; return false; }
    out = std::move(buf);
    if (rawHashOut) *rawHashOut = sha256Hex(out);
    bool bom = out.size() >= 3 && (unsigned char)out[0] == 0xEF && (unsigned char)out[1] == 0xBB && (unsigned char)out[2] == 0xBF;
    if (hasBomOut) *hasBomOut = bom;
    if (bom) out.erase(0, 3);
    return true;
}

static Json statFileJsonFromData(const WIN32_FILE_ATTRIBUTE_DATA& fad) {
    Json j = Json::object();
    ULARGE_INTEGER ft{{fad.ftLastWriteTime.dwLowDateTime, fad.ftLastWriteTime.dwHighDateTime}}, sz{{fad.nFileSizeLow, fad.nFileSizeHigh}};
    j["exists"] = true; j["mtimeMs"] = (double)((int64_t)((ft.QuadPart - 116444736000000000ULL) / 10000ULL)); j["size"] = (double)sz.QuadPart;
    return j;
}

static Json statFileJson(const std::wstring& path) {
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) { Json j = Json::object(); j["exists"] = false; return j; }
    return statFileJsonFromData(fad);
}

// The user can rename a citation without enabling the local agent. A TeX input
// is not authority to traverse a junction, read an alternate stream or modify
// a hard-linked file. Check the exact handle used to take the snapshot.
static HANDLE openRenameSource(std::wstring root, std::wstring file) {
    std::replace(root.begin(), root.end(), L'/', L'\\');
    std::replace(file.begin(), file.end(), L'/', L'\\');
    if (root.empty() || root.find(L'\0') != root.npos || file.find(L'\0') != file.npos ||
        !fs::path(root).is_absolute() || !fs::path(file).is_absolute() ||
        file.starts_with(L"\\\\") || file.find(L':', 2) != file.npos) return INVALID_HANDLE_VALUE;
    if (root.back() != L'\\') root += L'\\';
    if (!file.starts_with(root) || file.size() <= root.size()) return INVALID_HANDLE_VALUE;
    auto ext = fs::path(file).extension().wstring();
    if (_wcsicmp(ext.c_str(), L".tex") && _wcsicmp(ext.c_str(), L".ltx") &&
        _wcsicmp(ext.c_str(), L".bib")) return INVALID_HANDLE_VALUE;
    HANDLE h = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                           FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (h == INVALID_HANDLE_VALUE) return h;
    BY_HANDLE_FILE_INFORMATION info{};
    std::wstring finalName(32768, 0);
    const DWORD n = GetFinalPathNameByHandleW(h, finalName.data(), DWORD(finalName.size()), FILE_NAME_NORMALIZED);
    if (n && n < finalName.size() && GetFileInformationByHandle(h, &info) &&
        info.nNumberOfLinks == 1 && !info.nFileSizeHigh && info.nFileSizeLow <= 12 * 1024 * 1024 &&
        !(info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))) {
        finalName.resize(n);
        if (finalName == L"\\\\?\\" + file) return h;
    }
    CloseHandle(h);
    return INVALID_HANDLE_VALUE;
}

static bool buildFileReadJson(const std::wstring& wp, Json& res, std::string& err, HANDLE ownedFile = INVALID_HANDLE_VALUE) {
    std::string content, hash; bool bom = false, hasStat = false;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!readFileUtf8(wp, content, err, &bom, &hash, &fad, &hasStat, ownedFile)) return false;
    res = Json::object(); res["path"] = wideToUtf8(wp); res["content"] = std::move(content);
    res["sha256"] = std::move(hash); res["hasBom"] = bom;
    res["stat"] = hasStat ? statFileJsonFromData(fad) : statFileJson(wp);
    std::string existingPdf;
    if (ownedFile == INVALID_HANDLE_VALUE && wp.size() >= 4 && _wcsicmp(wp.c_str() + wp.size() - 4, L".tex") == 0) {
        fs::path pdf = fs::path(wp); pdf.replace_extension(L".pdf");
        DWORD attr = GetFileAttributesW(pdf.c_str());
        if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0) existingPdf = wideToUtf8(pdf.wstring());
    }
    res["existingPdf"] = std::move(existingPdf);
    return true;
}

static std::wstring showFileDialog(HWND owner, bool save, const std::wstring& defName = L"", bool en = false, bool ipad = false) {
    IFileDialog* dlg = nullptr;
    if (FAILED(CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg))) || !dlg) return {};
    if (save) {
        std::wstring ext = defName.empty() ? L"" : fs::path(defName).extension().wstring();
        std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
        if (ext == L".pdf") {
            COMDLG_FILTERSPEC flt[] = {{L"PDF Document (*.pdf)", L"*.pdf"}, {L"All Files (*.*)", L"*.*"}};
            dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Export PDF" : L"导出 PDF 文档"); dlg->SetDefaultExtension(L"pdf");
        } else if (ext == L".md") {
            COMDLG_FILTERSPEC flt[] = {{L"Markdown (*.md)", L"*.md"}, {L"All Files (*.*)", L"*.*"}};
            dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Export Markdown" : L"导出 Markdown"); dlg->SetDefaultExtension(L"md");
        } else if (ext == L".json") {
            COMDLG_FILTERSPEC flt[] = {{L"JSON (*.json)", L"*.json"}, {L"All Files (*.*)", L"*.*"}};
            dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Export JSON" : L"导出 JSON"); dlg->SetDefaultExtension(L"json");
        } else if (ext == L".bib") {
            COMDLG_FILTERSPEC flt[] = {{L"BibTeX (*.bib)", L"*.bib"}, {L"All Files (*.*)", L"*.*"}};
            dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Save BibTeX Library" : L"保存 BibTeX 文献库"); dlg->SetDefaultExtension(L"bib");
        } else {
            COMDLG_FILTERSPEC flt[] = {{L"TeX Document (*.tex)", L"*.tex"}, {L"All Files (*.*)", L"*.*"}};
            dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Save LaTeX Document" : L"保存 LaTeX 文档"); dlg->SetDefaultExtension(L"tex");
        }
        if (!defName.empty()) dlg->SetFileName(defName.c_str());
    } else if (ipad) {
        COMDLG_FILTERSPEC flt[] = {{L"TeX / PDF", L"*.tex;*.pdf"}};
        dlg->SetFileTypes(1, flt); dlg->SetTitle(en ? L"Share with iPad" : L"与 iPad 共享");
    } else {
        COMDLG_FILTERSPEC flt[] = {{L"TeX Documents (*.tex;*.bib;*.cls;*.sty)", L"*.tex;*.bib;*.cls;*.sty"}, {L"All Files (*.*)", L"*.*"}};
        dlg->SetFileTypes(2, flt); dlg->SetTitle(en ? L"Open LaTeX Document" : L"打开 LaTeX 文档");
    }
    std::wstring res;
    if (SUCCEEDED(dlg->Show(owner))) {
        IShellItem* it = nullptr;
        if (SUCCEEDED(dlg->GetResult(&it)) && it) {
            PWSTR p = nullptr; if (SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) { res = p; CoTaskMemFree(p); }
            it->Release();
        }
    }
    dlg->Release(); return res;
}

static Json listProjectFilesJson(const std::wstring& dirPath) {
    Json arr = Json::array(); std::error_code ec; fs::path root(dirPath);
    if (!fs::is_directory(root, ec)) return arr;
    auto okExt = [](const std::wstring& name) {
        size_t dot = name.rfind(L'.');
        if (dot == std::wstring::npos || dot + 1 >= name.size()) return false;
        std::wstring e = name.substr(dot);
        std::transform(e.begin(), e.end(), e.begin(), ::towlower);
        return e == L".tex" || e == L".bib" || e == L".sty" || e == L".cls" || e == L".bst" || e == L".md" || e == L".txt";
    };
    struct Entry { std::wstring name, rel, full; bool isDir; int depth; };
    struct DirChild { fs::path path; std::wstring name; bool isDir; };
    std::vector<Entry> items;
    items.reserve(64);
    auto walk = [&](auto& self, const fs::path& cur, const std::wstring& relPrefix, int depth) -> void {
        if (depth > 3 || items.size() > 240) return;
        std::error_code lec; std::vector<DirChild> es;
        for (const auto& de : fs::directory_iterator(cur, lec)) {
            std::wstring n = de.path().filename().wstring();
            if (n.empty() || n[0] == L'.' || n == L"node_modules" || n == L"out" || n == L"build") continue;
            bool isDir = de.is_directory(lec);
            if (!isDir && !okExt(n)) continue;
            es.push_back({de.path(), std::move(n), isDir});
        }
        std::sort(es.begin(), es.end(), [](const DirChild& a, const DirChild& b) {
            return (a.isDir != b.isDir) ? (a.isDir > b.isDir) : (a.name < b.name);
        });
        for (const auto& de : es) {
            std::wstring rel = relPrefix.empty() ? de.name : (relPrefix + L"\\" + de.name);
            if (de.isDir) {
                size_t before = items.size();
                items.push_back({de.name, rel, de.path.wstring(), true, depth});
                self(self, de.path, rel, depth + 1);
                if (items.size() == before + 1) items.pop_back();
            } else {
                items.push_back({de.name, std::move(rel), de.path.wstring(), false, depth});
            }
            if (items.size() > 240) break;
        }
    };
    walk(walk, root, L"", 0);
    for (const auto& it : items) {
        Json o = Json::object(); o["name"] = wideToUtf8(it.name); o["relPath"] = wideToUtf8(it.rel);
        o["fullPath"] = wideToUtf8(it.full); o["isDir"] = it.isDir; o["depth"] = it.depth; arr.push(std::move(o));
    }
    return arr;
}

// A minimized window may drop browser caches. Keep script execution and file
// watchers alive, and restore the normal target before the first visible resize.
static void updateMemoryTarget(WindowSlot& s, bool low) {
    if (!s.webview || s.lowMemoryTarget == low) return;
    ICoreWebView2_19* view = nullptr;
    if (FAILED(s.webview->QueryInterface(IID_ICoreWebView2_19, (void**)&view)) || !view) return;
    const auto target = low ? COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW : COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL;
    if (SUCCEEDED(view->put_MemoryUsageTargetLevel(target))) s.lowMemoryTarget = low;
    view->Release();
}

// Briefly lower the target after the last document closes. Allow a grace
// period for project switches. Do not suspend file watchers or script.
static void setEmptyEditor(WindowSlot& s, bool empty) {
    if (s.role != "editor" || s.emptyEditor == empty) return;
    s.emptyEditor = empty;
    KillTimer(s.hwnd, TXL_EMPTY_TIMER);
    if (s.minimized) return;
    if (empty) SetTimer(s.hwnd, TXL_EMPTY_TIMER, 1400, nullptr);
    else updateMemoryTarget(s, false);
}

static void resizeSlot(WindowSlot& s) {
    RECT rc{};
    if (!s.controller || !s.hwnd || s.minimized || !GetClientRect(s.hwnd, &rc) ||
        IsRectEmpty(&rc) || EqualRect(&s.lastBounds, &rc)) return;
    if (SUCCEEDED(s.controller->put_Bounds(rc))) s.lastBounds = rc;
}

// DOM resize already carries geometry. Only repaint caption controls on a
// change of state or at the end of a move (for workspace position capture).
static void reportChrome(WindowSlot& s, bool moved = false) {
    if (!s.webview || s.minimized || s.anim.active) return;
    const int state = (IsZoomed(s.hwnd) ? 1 : 0) | (s.isFullscreen ? 2 : 0);
    if (!moved && state == s.lastChromeState) return;
    s.lastChromeState = state;
    Json st = Json::object();
    st["maximized"] = (state & 1) != 0;
    st["fullscreen"] = s.isFullscreen;
    emitEvent(s, "window.state", st);
}
static void attachWebViewToSlot(WindowSlot& slot);
static void ensurePdfWindowCreated(bool focusWindow,bool dock=false);
static bool ensureMapWindowCreated(bool focusWindow);

static WindowSlot& windowTarget(const WindowSlot& sender, const Json* params) {
    const auto target = sArg(params, "target", sender.role);
    if (target == "map") return g_app.mapWin;
    return target == "pdf" ? g_app.pdfWin : g_app.editorWin;
}

static POINT windowMinimum(const WindowSlot& slot, UINT dpi) {
    const bool map = slot.role == "map";
    return { MulDiv(map ? 360 : 520, dpi, 96), MulDiv(map ? 350 : 420, dpi, 96) };
}

static void focusEditorHwnd() {
    if (!g_app.editorWin.hwnd) return;
    ShowWindow(g_app.editorWin.hwnd, IsIconic(g_app.editorWin.hwnd) ? SW_RESTORE : SW_SHOW);
    if (g_app.verifyDir.empty()) SetForegroundWindow(g_app.editorWin.hwnd);
}

static void toggleFullscreen(WindowSlot& slot, bool enable) {
    if (enable == slot.isFullscreen || !slot.hwnd) return;
    slot.isFullscreen = enable;
    if (enable) {
        slot.prevStyle = (DWORD)GetWindowLongW(slot.hwnd, GWL_STYLE);
        GetWindowPlacement(slot.hwnd, &slot.prevPlacement);
        MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromWindow(slot.hwnd, MONITOR_DEFAULTTONEAREST), &mi);
        SetWindowLongW(slot.hwnd, GWL_STYLE, slot.prevStyle & ~WS_OVERLAPPEDWINDOW);
        SetWindowPos(slot.hwnd, HWND_TOP, mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right - mi.rcMonitor.left, mi.rcMonitor.bottom - mi.rcMonitor.top, SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    } else {
        SetWindowLongW(slot.hwnd, GWL_STYLE, slot.prevStyle ? slot.prevStyle : WS_OVERLAPPEDWINDOW);
        SetWindowPlacement(slot.hwnd, &slot.prevPlacement);
        SetWindowPos(slot.hwnd, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    }
    Json st = Json::object(); st["maximized"] = (bool)IsZoomed(slot.hwnd); st["fullscreen"] = slot.isFullscreen;
    emitEvent(slot, "window.state", st);
}

static void cancelWindowAnim(WindowSlot& slot) {
    if (slot.anim.active && slot.hwnd) KillTimer(slot.hwnd, TXL_WIN_ANIM_TIMER);
    slot.anim.active = false;
}

static bool isReduceMotionActive() {
    bool reduced = false;
    {
        std::lock_guard<std::mutex> lk(g_settingsMu);
        if (const Json* rm = g_app.preloadCached.settings.get("reduceMotion")) reduced = rm->asBool(false);
    }
    if (reduced) return true;
    BOOL clientAnim = TRUE;
    if (SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &clientAnim, 0) && !clientAnim) return true;
    return false;
}

static void applyWindowThemeChrome(HWND hwnd, bool dark, COLORREF captionColor = TEXLINE_DEFAULT_CAPTION_COLOR) {
    if (!hwnd || !IsWindow(hwnd)) return;
    BOOL useDark = dark ? TRUE : FALSE;
    DwmSetWindowAttribute(hwnd, DWMWA_IMMERSIVE_DARK_VAL, &useDark, sizeof(useDark));
    DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR_VAL, &captionColor, sizeof(captionColor));
}

static void resolveThemeChromeFromSettings(const Json& settings, bool& outDark, COLORREF& outCaption) {
    outDark = false;
    outCaption = TEXLINE_DEFAULT_CAPTION_COLOR;
    const Json* exts = settings.get("enabledExtensions");
    bool themeExtOn = exts && exts->type == Json::Object && exts->get("appearanceThemes") && exts->get("appearanceThemes")->asBool(false);
    if (!themeExtOn) return;
    std::string pal = (settings.get("themePalette") && settings.get("themePalette")->type == Json::String)
        ? settings.get("themePalette")->asString()
        : ((settings.get("darkTheme") && settings.get("darkTheme")->asBool(false)) ? "dark-obsidian" : "light-classic");
    resolveThemePaletteChrome(pal, outDark, outCaption);
}

static UINT getMonitorDpiSafe(HMONITOR hm, HWND fallbackHwnd) {
    using GetDpiForMonitorFn = HRESULT(STDAPICALLTYPE*)(HMONITOR, int, UINT*, UINT*);
    static GetDpiForMonitorFn fn = []() -> GetDpiForMonitorFn {
        HMODULE mod = LoadLibraryW(L"shcore.dll");
        return mod ? reinterpret_cast<GetDpiForMonitorFn>(GetProcAddress(mod, "GetDpiForMonitor")) : nullptr;
    }();
    UINT dx = 0, dy = 0;
    if (fn && hm && SUCCEEDED(fn(hm, 0 /* MDT_EFFECTIVE_DPI */, &dx, &dy)) && dx >= 72 && dx <= 480) return dx;
    return fallbackHwnd ? GetDpiForWindow(fallbackHwnd) : 96;
}

// Explorer may remove a display without sending WM_DPICHANGED (same DPI).
// Keep intentionally spanning windows if a usable strip of the title bar remains.
static void recoverWindowOnDisplayChange(WindowSlot& slot) {
    HWND hwnd = slot.hwnd;
    if (!hwnd || !IsWindow(hwnd)) return;
    cancelWindowAnim(slot);
    if (IsIconic(hwnd) || IsZoomed(hwnd)) return;
    RECT rc{};
    if (!GetWindowRect(hwnd, &rc)) return;
    RECT caption{rc.left, rc.top, rc.right, std::min(rc.bottom, rc.top + MulDiv(40, GetDpiForWindow(hwnd), 96))};
    HMONITOR mon = MonitorFromRect(&caption, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    if (!mon || !GetMonitorInfoW(mon, &info)) return;
    RECT available = slot.isFullscreen ? info.rcMonitor : info.rcWork;
    RECT visible{};
    if (!slot.isFullscreen && IntersectRect(&visible, &caption, &available)
        && visible.right - visible.left >= 120 && visible.bottom - visible.top >= 20) return;
    const LONG width = available.right - available.left, height = available.bottom - available.top;
    if (width <= 0 || height <= 0) return;
    const LONG w = slot.isFullscreen ? width : std::min(width, rc.right - rc.left);
    const LONG h = slot.isFullscreen ? height : std::min(height, rc.bottom - rc.top);
    SetWindowPos(hwnd, nullptr, std::clamp(rc.left, available.left, available.right - w),
        std::clamp(rc.top, available.top, available.bottom - h), w, h, SWP_NOACTIVATE | SWP_NOZORDER);
}

static void startWindowBoundsAnim(WindowSlot& slot, int x, int y, int w, int h, bool maximizeAfter, bool allowAnimate) {
    if (!slot.hwnd || !IsWindow(slot.hwnd)) return;
    cancelWindowAnim(slot);
    if (slot.isFullscreen) toggleFullscreen(slot, false);
    bool wasZoomed = IsZoomed(slot.hwnd) != FALSE;
    if (maximizeAfter && (wasZoomed || !allowAnimate || isReduceMotionActive())) {
        RECT des{x, y, x + w, y + h};
        MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromRect(&des, MONITOR_DEFAULTTONEAREST), &mi);
        WINDOWPLACEMENT wp{sizeof(wp)};
        GetWindowPlacement(slot.hwnd, &wp);
        wp.rcNormalPosition = RECT{
            x - (mi.rcWork.left - mi.rcMonitor.left),
            y - (mi.rcWork.top - mi.rcMonitor.top),
            x + w - (mi.rcWork.left - mi.rcMonitor.left),
            y + h - (mi.rcWork.top - mi.rcMonitor.top),
        };
        wp.showCmd = SW_SHOWMAXIMIZED;
        SetWindowPlacement(slot.hwnd, &wp);
        return;
    }
    if (wasZoomed) ShowWindow(slot.hwnd, SW_RESTORE);
    RECT cur{}; GetWindowRect(slot.hwnd, &cur);
    int dx = std::abs(x - (int)cur.left), dy = std::abs(y - (int)cur.top);
    int dw = std::abs(w - (int)(cur.right - cur.left)), dh = std::abs(h - (int)(cur.bottom - cur.top));
    int maxDelta = std::max({dx, dy, dw, dh});
    bool canAnimate = allowAnimate && !wasZoomed && !IsIconic(slot.hwnd) && IsWindowVisible(slot.hwnd)
        && !isReduceMotionActive() && maxDelta >= 8 && (g_app.verifyDir.empty() || allowAnimate);
    if (!g_app.verifyDir.empty() && !allowAnimate) canAnimate = false;
    if (!canAnimate) {
        if (maximizeAfter) {
            RECT des{x, y, x + w, y + h};
            MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromRect(&des, MONITOR_DEFAULTTONEAREST), &mi);
            WINDOWPLACEMENT wp{sizeof(wp)}; GetWindowPlacement(slot.hwnd, &wp);
            wp.rcNormalPosition = RECT{
                x - (mi.rcWork.left - mi.rcMonitor.left),
                y - (mi.rcWork.top - mi.rcMonitor.top),
                x + w - (mi.rcWork.left - mi.rcMonitor.left),
                y + h - (mi.rcWork.top - mi.rcMonitor.top),
            };
            wp.showCmd = SW_SHOWMAXIMIZED;
            SetWindowPlacement(slot.hwnd, &wp);
        } else {
            SetWindowPos(slot.hwnd, nullptr, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        return;
    }
    slot.anim.active = true;
    slot.anim.startRc = cur;
    slot.anim.endRc = RECT{x, y, x + w, y + h};
    slot.anim.maximizeAfter = maximizeAfter;
    slot.anim.durationMs = std::max(210.0, std::min(310.0, 190.0 + maxDelta * 0.14));
    QueryPerformanceCounter(&slot.anim.startQpc);
    SetTimer(slot.hwnd, TXL_WIN_ANIM_TIMER, 8, nullptr);
}

static void stepWindowBoundsAnim(WindowSlot& slot) {
    if (!slot.anim.active || !slot.hwnd || !IsWindow(slot.hwnd)) { cancelWindowAnim(slot); return; }
    LARGE_INTEGER now{}, freq{};
    QueryPerformanceCounter(&now);
    QueryPerformanceFrequency(&freq);
    double elapsedMs = freq.QuadPart > 0 ? (double)(now.QuadPart - slot.anim.startQpc.QuadPart) * 1000.0 / (double)freq.QuadPart : slot.anim.durationMs;
    double t = std::max(0.0, std::min(1.0, elapsedMs / slot.anim.durationMs));
    double inv = 1.0 - t;
    double ease = 1.0 - inv * inv * inv * inv; // Quartic ease-out: fast start, feather-soft settle
    auto lerp = [&](LONG a, LONG b) -> int { return (int)std::lround((double)a + ((double)b - (double)a) * ease); };
    int cx = lerp(slot.anim.startRc.left, slot.anim.endRc.left);
    int cy = lerp(slot.anim.startRc.top, slot.anim.endRc.top);
    int cw = lerp(slot.anim.startRc.right - slot.anim.startRc.left, slot.anim.endRc.right - slot.anim.endRc.left);
    int ch = lerp(slot.anim.startRc.bottom - slot.anim.startRc.top, slot.anim.endRc.bottom - slot.anim.endRc.top);
    if (t >= 1.0) {
        RECT fin = slot.anim.endRc;
        bool maxAfter = slot.anim.maximizeAfter;
        cancelWindowAnim(slot);
        SetWindowPos(slot.hwnd, nullptr, fin.left, fin.top, fin.right - fin.left, fin.bottom - fin.top, SWP_NOZORDER | SWP_NOACTIVATE);
        if (maxAfter) ShowWindow(slot.hwnd, SW_MAXIMIZE);
    } else {
        SetWindowPos(slot.hwnd, nullptr, cx, cy, std::max(320, cw), std::max(240, ch), SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

static void tileSideBySide() {
    if (!g_app.editorWin.hwnd) return;
    ensurePdfWindowCreated(false);
    if (g_app.editorWin.isFullscreen) toggleFullscreen(g_app.editorWin, false);
    if (g_app.pdfWin.hwnd && g_app.pdfWin.isFullscreen) toggleFullscreen(g_app.pdfWin, false);
    MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromWindow(g_app.editorWin.hwnd, MONITOR_DEFAULTTONEAREST), &mi);
    int l = mi.rcWork.left, t = mi.rcWork.top, w = mi.rcWork.right - l, h = mi.rcWork.bottom - t, hw = w / 2;
    bool anim = g_app.verifyDir.empty();
    startWindowBoundsAnim(g_app.editorWin, l, t, hw, h, false, anim);
    if (g_app.pdfWin.hwnd) {
        if (!IsWindowVisible(g_app.pdfWin.hwnd)) ShowWindow(g_app.pdfWin.hwnd, SW_SHOWNOACTIVATE);
        startWindowBoundsAnim(g_app.pdfWin, l + hw, t, w - hw, h, false, anim);
    }
}

// An explicit layout action. Never pull a window across a monitor boundary.
static const char* tilePaper() {
    WindowSlot* panes[] = { &g_app.editorWin, &g_app.pdfWin, &g_app.mapWin };
    HMONITOR monitor = nullptr;
    for (auto* pane : panes) {
        if (!pane->hwnd || !IsWindow(pane->hwnd) || pane->forceClose) return "missing";
        HMONITOR current = MonitorFromWindow(pane->hwnd, MONITOR_DEFAULTTONULL);
        if (!current || (monitor && current != monitor)) return "display";
        monitor = current;
    }
    MONITORINFO mi{sizeof(mi)};
    if (!GetMonitorInfoW(monitor, &mi)) return "display";
    const auto& work = mi.rcWork;
    const UINT dpi = getMonitorDpiSafe(monitor, panes[0]->hwnd);
    const POINT doc = windowMinimum(*panes[0], dpi), map = windowMinimum(*panes[2], dpi);
    const LONG w = work.right - work.left, h = work.bottom - work.top;
    RECT bounds[] = { work, work, work };
    if (w >= 2 * doc.x + map.x && h >= doc.y) {
        const LONG extra = w - (2 * doc.x + map.x);
        bounds[0].right = bounds[1].left = work.left + doc.x + extra * 35 / 100;
        bounds[1].right = bounds[2].left = work.right - map.x - extra * 37 / 100;
    } else if (w >= 2 * doc.x && h >= doc.y + map.y) {
        // Portrait and narrow displays keep the full-height editing column.
        bounds[0].right = bounds[1].left = bounds[2].left = work.left + w / 2;
        bounds[1].bottom = bounds[2].top = work.top + doc.y + (h - doc.y - map.y) * 55 / 100;
    } else if (w >= doc.x && h >= 2 * doc.y + map.y) {
        // A portrait monitor can fit three full-width strips.
        const LONG extra = h - (2 * doc.y + map.y);
        bounds[0].bottom = bounds[1].top = work.top + doc.y + extra / 3;
        bounds[1].bottom = bounds[2].top = work.bottom - map.y - extra / 3;
    } else return "space";

    // Move all three surfaces in one transaction, avoiding three simultaneous
    // streams of WebView resizes and PDF re-rasterization during the transition.
    for (auto* pane : panes) {
        cancelWindowAnim(*pane);
        if (pane->isFullscreen) toggleFullscreen(*pane, false);
        if (IsIconic(pane->hwnd) || IsZoomed(pane->hwnd)) ShowWindow(pane->hwnd, SW_SHOWNOACTIVATE);
    }
    HDWP change = BeginDeferWindowPos(3);
    for (size_t i = 0; i < 3 && change; ++i) {
        const auto& r = bounds[i];
        change = DeferWindowPos(change, panes[i]->hwnd, nullptr, r.left, r.top,
            r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW);
    }
    return change && EndDeferWindowPos(change) ? nullptr : "display";
}

#include "ipad_companion.h"

static LocalAgentControl g_localAgent(
    [](const Json& data) { emitEvent(g_app.editorWin, "localAgent.request", data); },
    [](const Json& data) { emitEventAll("localAgent.activity", data); }
);

#include "live_writing.inc"
#include "native_preview.inc"
#include "reader_window.inc"
static bool parked=false,waking=false,parkingApproved=false;
static std::string wakeAction;
static constexpr UINT parkMessage=WM_APP+79;
static constexpr UINT wakeFailureMessage=WM_APP+80;
static UINT_PTR wakeTimer=0;
// Keep the wake exclusive through app.init. The environment and controller
// callbacks both run before the editor has installed its message handlers.
static void finishWake(WindowSlot& s){
    if(wakeTimer)KillTimer(s.hwnd,wakeTimer);
    wakeTimer=0;waking=false;wakeAction.clear();
}
static void abandonWake(uint64_t gen){
    auto& s=g_app.editorWin;
    if(!parked||!waking||s.generation!=gen||g_app.shuttingDown)return;
    ++s.generation;
    if(s.controller){s.controller->Close();s.controller->Release();s.controller=nullptr;}
    if(s.webview){s.webview->Release();s.webview=nullptr;}
    if(g_app.env){g_app.env->Release();g_app.env=nullptr;}
    finishWake(s);
    InvalidateRect(s.hwnd,nullptr,TRUE);
}
static void failWakeLater(WindowSlot& s,uint64_t gen){
    // Leave WebView2's callback before closing its controller.
    if(&s==&g_app.editorWin&&s.hwnd&&parked&&waking&&s.generation==gen)
        PostMessageW(s.hwnd,wakeFailureMessage,WPARAM(gen),0);
}
static bool startEditorWeb(){
    static HMODULE hLoader = LoadLibraryW((fs::path(g_app.exeDir) / L"WebView2Loader.dll").wstring().c_str());
    if (!hLoader) hLoader = LoadLibraryW(L"WebView2Loader.dll");
    auto createEnv = hLoader ? (CreateWebView2EnvWithOptionsFn)GetProcAddress(hLoader, "CreateCoreWebView2EnvironmentWithOptions") : nullptr;
    if (!createEnv) { MessageBoxW(g_app.editorWin.hwnd, L"缺少或无法加载 WebView2Loader.dll", L"TeXline", MB_ICONERROR); return false; }
    const auto gen=g_app.editorWin.generation.load();
    auto* eh = new ComHandler<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
        IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, [gen](HRESULT hr, ICoreWebView2Environment* env) -> HRESULT {
            auto& s=g_app.editorWin;
            if(g_app.shuttingDown||!s.hwnd||s.generation!=gen||g_app.env)return S_OK;
            if(FAILED(hr)||!env){
                if(parked)failWakeLater(s,gen);
                else MessageBoxW(s.hwnd,L"WebView2 运行时初始化失败",L"TeXline",MB_ICONERROR);
                return hr;
            }
            g_app.env = env; env->AddRef(); attachWebViewToSlot(g_app.editorWin); return S_OK;
        });
    // Ask Chromium to use its smaller cache budgets without disabling hardware
    // compositing. Keep V8 speed optimizations for long CodeMirror documents.
    // Leave explicit runtime overrides intact. Scope this to
    // environment creation so child tools do not inherit the editor policy.
    constexpr auto browserArgs = L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    const bool ownArgs = !GetEnvironmentVariableW(browserArgs, nullptr, 0) &&
        GetLastError() == ERROR_ENVVAR_NOT_FOUND &&
        SetEnvironmentVariableW(browserArgs,
            L"--enable-low-end-device-mode --js-flags=--no-optimize-for-size");
    HRESULT rc=createEnv(nullptr, g_app.userDataDir.c_str(), nullptr, eh); eh->Release();
    if (ownArgs) SetEnvironmentVariableW(browserArgs, nullptr);


    return SUCCEEDED(rc);
}
static void wakeEditor(const char* action){
    if(!parked||waking||g_app.shuttingDown)return;
    wakeAction=action;
    waking=true;
    auto& s=g_app.editorWin;
    const auto gen=s.generation.load();
    // Also recover if navigation never reaches app.init. A stale timer from
    // a previous attempt cannot cancel the next generation.
    wakeTimer=SetTimer(s.hwnd,UINT_PTR(0x10000)+gen,30000,nullptr);
    if(!wakeTimer||!startEditorWeb())abandonWake(gen);
}
static void parkEditor(WindowSlot& s){
    if(s.role!="editor"||!s.ready||!s.emptyEditor||g_app.compiler.isRunning()||
        g_app.mapWin.hwnd||!g_app.pendingOpenFiles.empty()){
        if(s.webview)s.webview->ExecuteScript(L"document.body.inert=false",nullptr);
        return;
    }
    if(g_app.pdfWin.hwnd)DestroyWindow(g_app.pdfWin.hwnd);
    KillTimer(s.hwnd,TXL_EMPTY_TIMER);
    KillTimer(s.hwnd,TXL_MINIMIZED_TIMER);
    g_app.fileWatcher.stop();g_app.pdfWatcher.stop();g_app.previews.cancel(true);
    g_app.initialFile.clear();g_app.activePdfPath.clear();g_app.activePdfTitle.clear();
    g_app.hasPendingPdfRestore=g_app.hasPendingForwardSync=g_app.hasPendingPdfSyncMeta=false;
    parked=true;s.ready=false;s.generation.fetch_add(1);
    s.lastBounds={};s.lastChromeState=-1;s.lowMemoryTarget=false;
    if(s.controller){s.controller->Close();s.controller->Release();s.controller=nullptr;}
    if(s.webview){s.webview->Release();s.webview=nullptr;}
    if(g_app.env){g_app.env->Release();g_app.env=nullptr;}
    native_preview::released(s);
    SetWindowTextW(s.hwnd,L"TeXline");
    SetWindowPos(s.hwnd,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE);
    InvalidateRect(s.hwnd,nullptr,TRUE);
}
static void paintEmpty(HWND h){
    PAINTSTRUCT ps{};HDC dc=BeginPaint(h,&ps);
    RECT rc{};GetClientRect(h,&rc);
    FillRect(dc,&rc,(HBRUSH)GetStockObject(WHITE_BRUSH));
    HFONT f=CreateFontW(-MulDiv(23,GetDpiForWindow(h),96),0,0,0,FW_SEMIBOLD,0,0,0,
        DEFAULT_CHARSET,0,0,CLEARTYPE_QUALITY,0,L"Segoe UI");
    auto old=SelectObject(dc,f);SetBkMode(dc,TRANSPARENT);SetTextColor(dc,RGB(13,15,18));
    SIZE size{};GetTextExtentPoint32W(dc,L"TeXline",7,&size);
    int x=(rc.right-size.cx)/2,y=(rc.bottom-size.cy)/2;
    TextOutW(dc,x,y,L"TeXline",7);SetTextColor(dc,RGB(37,99,235));TextOutW(dc,x+size.cx,y,L"_",1);
    SelectObject(dc,old);DeleteObject(f);EndPaint(h,&ps);
}

static void handleRpcMessage(WindowSlot& slot, const std::string& rawJson) {
    Json req; if (!Json::parse(rawJson, req) || req.type != Json::Object) return;
    Json id = req.get("id") ? *req.get("id") : Json(0);
    std::string m = sArg(&req, "method");
    const Json* p = req.get("params");
    auto reply = [&](const Json& r) { sendResponse(slot, id, r); };
    auto ok = [&]() { sendResponse(slot, id, Json(true)); };

    // Keep document changes, watchers, settings writes and compilation in the
    // editor. The detached viewer reads only what its previews need.
    if (slot.role == "map" && m != "app.init" && m != "window.mapMessage" && m != "window.tilePaper" &&
        m != "window.closeMap" && m != "window.startDrag" && m != "window.startResize" &&
        m != "window.setTitle" && m != "window.setFullscreen" && m != "window.close" &&
        m != "window.minimize" && m != "window.toggleMaximize" && m != "window.focusEditor" &&
        m != "window.getBounds" && m != "window.setBounds" && m != "file.stat" && m != "file.statMany" &&
        m != "collab.readFileBase64" && m != "synctex.forward" && m != "pdf.native")
        return sendError(slot, id, "Not available in map window");

    if (m == "window.openMap") {
        if (slot.role != "editor") return sendError(slot, id, "Editor only");
        const bool opened = ensureMapWindowCreated(bArg(p, "focus", true));
        Json r = Json::object();
        r["ok"] = opened;
        r["ready"] = opened && g_app.mapHandshake;
        r["generation"] = opened ? double(g_app.mapWin.generation.load()) : 0.0;
        return reply(r);
    }
    if (m == "window.tilePaper") {
        const char* reason = tilePaper();
        Json r = Json::object();
        r["ok"] = !reason;
        if (reason) r["reason"] = reason;
        return reply(r);
    }
    if (m == "window.mapMessage" || m == "window.closeMap") {
        auto& map = g_app.mapWin;
        const bool editor = &slot == &g_app.editorWin;
        const double generation = double(map.generation.load());
        const bool current = p && p->get("generation") ? nArg(p, "generation", -1) == generation
            : !editor || m == "window.closeMap";
        Json r = Json::object();
        r["ok"] = false;
        if ((!editor && &slot != &map) || !map.hwnd || map.forceClose || !current) return reply(r);
        if (m == "window.closeMap") {
            if (editor) {
                r["ok"] = bool(DestroyWindow(map.hwnd));
                return reply(r);
            }
            // Never close a controller inside its own WebMessageReceived callback.
            r["ok"] = true;
            map.forceClose = true;
            reply(r);
            PostMessageW(map.hwnd, WM_CLOSE, 0, 0);
            return;
        }
        const Json* body = p ? p->get("payload") : nullptr;
        if (!body || body->type != Json::String || body->str.size() > 24 * 1024 * 1024 ||
            !map.ready || !g_app.editorWin.ready || (editor && !g_app.mapHandshake)) return reply(r);
        if (!editor) g_app.mapHandshake = true;
        Json ev = Json::object();
        ev["generation"] = generation;
        ev["payload"] = std::move(req["params"]["payload"]);
        emitEvent(editor ? map : g_app.editorWin, "map.message", std::move(ev));
        r["ok"] = true;
        return reply(r);
    }

    if (m == "ipad.control" && slot.role == "editor") return reply(g_ipad.control(p));
    if (m.starts_with("localAgent.")) {
        const Json empty;
        const auto& args = p ? *p : empty;
        if (m == "localAgent.control") {
            const bool fromEditor = (slot.role == "editor");
            if (!fromEditor && sArg(p, "op") != "yield") return sendError(slot, id, "Editor only");
            return reply(g_localAgent.control(args, fromEditor));
        }
        if (slot.role != "editor") return sendError(slot, id, "Editor only");
        if (m == "localAgent.status") return reply(g_localAgent.status());
        if (m == "localAgent.setEnabled") return reply(g_localAgent.setEnabled(args));
        if (m == "localAgent.reply") return reply(g_localAgent.reply(args));
        if (m == "localAgent.setWorkspace") return reply(g_localAgent.setWorkspace(args));
        if (m == "localAgent.detectClients") return runAsyncRpc(slot, id, &LocalAgentControl::detectClients);
        if (m == "localAgent.writeClientConfig") return runAsyncRpc(slot, id, [args] { return LocalAgentControl::writeClientConfig(args); });
        if (m == "localAgent.testMcp") return runAsyncRpc(slot, id, &LocalAgentControl::testMcp);
        if (m == "localAgent.setCliPath") {
            if (!args.get("enabled") || args.get("enabled")->type != Json::Bool) return sendError(slot, id, "Expected enabled");
            return runAsyncRpc(slot, id, [enable = bArg(p, "enabled")] { return LocalAgentControl::setCliPath(enable); });
        }
    }
    if (m == "pdf.native") return native_preview::invoke(slot,id,p);
    if (m == "live.command" || m == "reader.open") {
        if (&slot != &g_app.editorWin) return sendError(slot,id,"Editor only");
        if (m == "live.command") return reply(livewriting::command(p));
        return reply(livewriting::reader(wArg(p,"path"),isEnUiFromSettings()));
    }
    if (m == "app.init") {
        slot.ready = true;
        if (!g_app.preloadConsumed && g_app.preloadFuture.valid()) { g_app.preloadCached = g_app.preloadFuture.get(); g_app.preloadConsumed = true; }
        Json res = Json::object();
        if(slot.role=="editor"&&parked){
            parked=false;res["wakeEditor"]=wakeAction;finishWake(slot);
            SetWindowPos(slot.hwnd,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE);
        }
        res["nativePreview"] = native_preview::enabled();
        res["version"] = TEXLINE_VERSION_STR; res["role"] = slot.role; res["initialFile"] = wideToUtf8(g_app.initialFile);
        if (trialEngineAvailable()) res["trialAvailable"] = true;
        if (slot.role == "editor" && g_app.preloadCached.hasInitialDoc) {
            res["initialDoc"] = std::move(g_app.preloadCached.initialDoc);
            g_app.preloadCached.hasInitialDoc = false;
        }
        if (slot.role == "pdf" && g_app.hasPendingPdfRestore) {
            res["pendingPdfRestore"] = g_app.pendingPdfRestore;
            g_app.hasPendingPdfRestore = false;
        }
        if (slot.role == "pdf" && g_app.hasPendingForwardSync) {
            res["pendingForwardSync"] = g_app.pendingForwardSync;
            g_app.hasPendingForwardSync = false;
        }
        if (slot.role == "pdf" && g_app.hasPendingPdfSyncMeta) {
            res["pendingPdfSyncMeta"] = g_app.pendingPdfSyncMeta;
            g_app.hasPendingPdfSyncMeta = false;
        }
        res["bootElapsedMs"] = (double)(GetTickCount64() - g_app.startTickMs);
        res["activePdfPath"] = g_app.activePdfPath; res["activePdfTitle"] = g_app.activePdfTitle;
        res["maximized"] = (bool)IsZoomed(slot.hwnd); res["fullscreen"] = slot.isFullscreen;
        res["dpiScale"] = (double)GetDpiForWindow(slot.hwnd) / 96.0;
        res["allowCapture"] = g_app.allowCapture; res["verifyDir"] = (slot.role == "editor") ? wideToUtf8(g_app.verifyDir) : "";
        { std::lock_guard<std::mutex> lk(g_app.toolsMutex); res["texTools"] = texToolsFlagsJson(g_app.texTools); }
        bool initDark = false; COLORREF initCaption = RGB(247, 248, 250);
        {
            std::lock_guard<std::mutex> lk(g_settingsMu);
            res["settings"] = g_app.preloadCached.settings;
#if __has_include("texline_trial_default.inc")
            // Opted-in local builds only. Respect a saved choice and keep it out
            // of the on-disk settings until the user changes the switch.
            if (trialEngineAvailable() && !g_app.preloadCached.settings.get("trialXeTeX"))
                res["settings"]["trialXeTeX"] = true;
#endif
            resolveThemeChromeFromSettings(g_app.preloadCached.settings, initDark, initCaption);
        }
        applyWindowThemeChrome(g_app.editorWin.hwnd, initDark, initCaption);
        applyWindowThemeChrome(g_app.pdfWin.hwnd, initDark, initCaption);
        applyWindowThemeChrome(g_app.mapWin.hwnd, initDark, initCaption);
        reply(res);
        if (slot.role == "editor" && !g_app.pendingOpenFiles.empty()) {
            for (const auto& it : g_app.pendingOpenFiles) { Json ev = Json::object(); ev["path"] = it.first; ev["forwardedAtTick"] = it.second; emitEvent(slot, "app.openFile", ev); }
            g_app.pendingOpenFiles.clear();
        }
        return;
    }

    if (m == "window.minimize") { cancelWindowAnim(slot); ShowWindow(slot.hwnd, SW_MINIMIZE); return ok(); }
    if (m == "window.toggleMaximize") { cancelWindowAnim(slot); if (slot.isFullscreen) toggleFullscreen(slot, false); else ShowWindow(slot.hwnd, IsZoomed(slot.hwnd) ? SW_RESTORE : SW_MAXIMIZE); return reply(Json((bool)IsZoomed(slot.hwnd))); }
    if (m == "window.close") { cancelWindowAnim(slot); slot.forceClose = true; PostMessageW(slot.hwnd, WM_CLOSE, 0, 0); return ok(); }
    if (m == "window.startDrag") { cancelWindowAnim(slot); if (!slot.isFullscreen) { ReleaseCapture(); SendMessageW(slot.hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0); } return ok(); }
    if (m == "window.startResize") {
        cancelWindowAnim(slot);
        std::string e = sArg(p, "edge");
        WPARAM sc = e == "top" ? SC_SIZE+WMSZ_TOP : e == "bottom" ? SC_SIZE+WMSZ_BOTTOM : e == "left" ? SC_SIZE+WMSZ_LEFT : e == "right" ? SC_SIZE+WMSZ_RIGHT : 0;
        if (sc && !IsZoomed(slot.hwnd) && !slot.isFullscreen) { ReleaseCapture(); SendMessageW(slot.hwnd, WM_SYSCOMMAND, sc, 0); }
        return ok();
    }
    if (m == "window.setTitle") {
        if(slot.role=="editor"&&bArg(p,"park")){
            if(!bArg(p,"workspaceEmpty")||!slot.ready)return reply(false);
            setEmptyEditor(slot,true);
            parkingApproved=!!PostMessageW(slot.hwnd,parkMessage,0,0);if(!parkingApproved)return reply(false);
            return ok();
        }
        if (p && p->get("workspaceEmpty")) setEmptyEditor(slot, bArg(p, "workspaceEmpty"));
        SetWindowTextW(slot.hwnd, wArg(p, "title", "TeXline").c_str());
        return ok();
    }
    if (m == "window.setFullscreen") { cancelWindowAnim(slot); toggleFullscreen(slot, bArg(p, "enabled")); return reply(Json(slot.isFullscreen)); }
    if (m == "window.sideBySide") { tileSideBySide(); return ok(); }
    if (m == "window.focusEditor") { focusEditorHwnd(); return ok(); }
    if (m == "window.requestCompile") { emitEvent(g_app.editorWin, "editor.requestCompile", Json::object()); return ok(); }
    if (m == "window.requestPublishPdf") { emitEvent(g_app.editorWin, "editor.requestPublishPdf", p ? *p : Json::object()); return ok(); }
    if (m == "window.requestPdfSource") { emitEvent(g_app.editorWin, "editor.requestPdfSource", p ? *p : Json::object()); return ok(); }
    if (m == "window.requestLayoutMode") { focusEditorHwnd(); emitEvent(g_app.editorWin, "editor.requestLayoutMode", p ? *p : Json::object()); return ok(); }
    if (m == "window.closePdf") { if(bArg(p,"embedded")&&!reader_window::docked)return ok(); if (g_app.pdfWin.hwnd && IsWindow(g_app.pdfWin.hwnd)) DestroyWindow(g_app.pdfWin.hwnd); return ok(); }
    if (m == "window.syncPdfMeta") {
        if (p) {
            if (g_app.pdfWin.ready.load()) { emitEvent(g_app.pdfWin, "pdf.syncMeta", *p); g_app.hasPendingPdfSyncMeta = false; }
            else { g_app.pendingPdfSyncMeta = *p; g_app.hasPendingPdfSyncMeta = true; }
        }
        return ok();
    }
    if (m == "pdf.watch") {
        std::string pp = sArg(p, "path");
        bool isSync = bArg(p, "isSync", false);
        bool toEditor = (sArg(p, "target", slot.role) == "editor");
        if (pp.empty()) {
            if (toEditor == g_app.pdfWatcherTargetsEditor.load()) {
                g_app.pdfWatcherTargetsEditor.store(false);
                g_app.pdfWatcher.stop();
            }
        } else {
            g_app.pdfWatcherTargetsEditor.store(toEditor);
            g_app.pdfWatcher.watch(utf8ToWide(pp), [toEditor](const std::wstring& cp, const WIN32_FILE_ATTRIBUTE_DATA* meta) {
                Json ev = Json::object(); ev["path"] = wideToUtf8(cp); ev["stat"] = meta ? statFileJsonFromData(*meta) : statFileJson(cp);
                WindowSlot& dst = toEditor ? g_app.editorWin : g_app.pdfWin;
                if (dst.ready.load()) emitEvent(dst, "pdf.externalChanged", ev);
            }, isSync);
        }
        return ok();
    }
    if (m == "window.notifyPdfStale") { if(reader_window::active()){if(bArg(p,"stale")){reader_window::pointCite=nullptr;reader_window::clearMark();}return ok();} if (g_app.pdfWin.hwnd && g_app.pdfWin.ready) emitEvent(g_app.pdfWin, "pdf.stale", p ? *p : Json::object()); return ok(); }
    if (m == "window.pdfReportState") { if (p && g_app.editorWin.hwnd && g_app.editorWin.ready) emitEvent(g_app.editorWin, "pdf.stateChanged", *p); return ok(); }
    if (m == "window.pdfRestoreState") { if(bArg(p,"embedded")&&!reader_window::docked)return ok(); if(p&&reader_window::active()){if(!bArg(p,"onlyOnOpen")||reader_window::openedNew)reader_window::go(*p);return ok();} if (p) { if (g_app.pdfWin.hwnd && g_app.pdfWin.ready) { emitEvent(g_app.pdfWin, "pdf.restoreState", *p); g_app.hasPendingPdfRestore = false; } else { g_app.pendingPdfRestore = *p; g_app.hasPendingPdfRestore = true; } } return ok(); }
    if (m == "window.openSettingsOnEditor") { focusEditorHwnd(); emitEvent(g_app.editorWin, "editor.openSettings", p ? *p : Json::object()); return ok(); }
    if (m == "window.editorInverseSync") { focusEditorHwnd(); if (p) emitEvent(g_app.editorWin, "editor.inverseSync", *p); return ok(); }
    if (m == "window.editorPointToCite") { if (p && g_app.editorWin.hwnd && g_app.editorWin.ready) emitEvent(g_app.editorWin, "editor.pointToCite", *p); return ok(); }
    if (m == "window.pdfCiteResult") { if(reader_window::active())return ok(); if (p && g_app.pdfWin.hwnd && g_app.pdfWin.ready) emitEvent(g_app.pdfWin, "pdf.citeResult", *p); return ok(); }
    if (m == "window.pdfForwardSync") {
        if(bArg(p,"embedded")&&!reader_window::docked)return sendError(slot,id,"No docked PDF");
        if(!reader_window::docked)ensurePdfWindowCreated(bArg(p, "focus", true));
        if(p&&reader_window::active()){
            if(p->get("control")){reader_window::control(sArg(p,"control"));return ok();}
            if(bArg(p,"find")){reader_window::focusSearch(false);return ok();}
            if(p->get("armCite")){reader_window::arm(*p);return ok();}
            if(bArg(p,"clearSync")){reader_window::clearMark();return ok();}
            if(reader_window::file.empty())reader_window::open();
            if(p->get("page"))reader_window::go(*p);
            return ok();
        }
        if (p) {
            if (g_app.pdfWin.ready) { emitEvent(g_app.pdfWin, "pdf.highlightSync", *p); g_app.hasPendingForwardSync = false; }
            else { g_app.pendingForwardSync = *p; g_app.hasPendingForwardSync = true; }
        }
        return ok();
    }
    if (m == "window.openPdf") {
        const bool dock=native_preview::enabled()&&bArg(p,"embedded");
        if(dock && slot.role!="editor")return sendError(slot,id,"Editor required");
        if(dock && bArg(p,"layoutOnly")){
            if(reader_window::docked)reader_window::place(*p);
            return ok();
        }
        if (std::string pp = sArg(p, "pdfPath"); !pp.empty()) g_app.activePdfPath = pp;
        if (std::string tt = sArg(p, "title"); !tt.empty()) g_app.activePdfTitle = tt;
        const Json* sm = (p && p->get("syncMeta") && p->get("syncMeta")->type == Json::Object) ? p->get("syncMeta") : nullptr;
        if (sm) { g_app.pendingPdfSyncMeta = *sm; g_app.hasPendingPdfSyncMeta = true; }
        ensurePdfWindowCreated(bArg(p, "focus", true),dock);
        if(dock&&!reader_window::active())return sendError(slot,id,"PDF window creation failed");
        if(reader_window::active()){
            if(dock)reader_window::place(*p);
            reader_window::open();
            if(g_app.hasPendingPdfRestore){reader_window::go(g_app.pendingPdfRestore);g_app.hasPendingPdfRestore=false;}
            return ok();
        }
        if (g_app.pdfWin.ready.load()) {
            Json ev = Json::object(); ev["pdfPath"] = g_app.activePdfPath; ev["title"] = g_app.activePdfTitle;
            if (sm) { ev["syncMeta"] = *sm; g_app.hasPendingPdfSyncMeta = false; }
            emitEvent(g_app.pdfWin, "pdf.load", ev);
        }
        return ok();
    }
    if (m == "window.getBounds") {
        WindowSlot& tgt = windowTarget(slot, p);
        Json r = Json::object(); r["ok"] = true;
        if (!tgt.hwnd || !IsWindow(tgt.hwnd)) { r["open"] = false; return reply(r); }
        bool maxd = IsZoomed(tgt.hwnd), mini = IsIconic(tgt.hwnd); RECT rc{};
        MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromWindow(tgt.hwnd, MONITOR_DEFAULTTONEAREST), &mi);
        if (maxd || mini) {
            WINDOWPLACEMENT wp{sizeof(wp)}; GetWindowPlacement(tgt.hwnd, &wp); rc = wp.rcNormalPosition;
            OffsetRect(&rc, mi.rcWork.left - mi.rcMonitor.left, mi.rcWork.top - mi.rcMonitor.top);
        } else GetWindowRect(tgt.hwnd, &rc);
        r["open"] = true; r["x"] = (int)rc.left; r["y"] = (int)rc.top; r["width"] = (int)(rc.right - rc.left); r["height"] = (int)(rc.bottom - rc.top); r["maximized"] = maxd;
        r["workLeft"] = (int)mi.rcWork.left; r["workTop"] = (int)mi.rcWork.top; r["workWidth"] = (int)(mi.rcWork.right - mi.rcWork.left); r["workHeight"] = (int)(mi.rcWork.bottom - mi.rcWork.top);
        return reply(r);
    }
    if (m == "window.setBounds") {
        WindowSlot& tgt = windowTarget(slot, p);
        if (slot.role == "map" && &tgt != &slot) return sendError(slot, id, "Map window only");
        if (!tgt.hwnd || !IsWindow(tgt.hwnd) || !p) return reply(Json(false));
        int x = iArg(p, "x", 40), y = iArg(p, "y", 40), w = iArg(p, "width", 980), h = iArg(p, "height", 740);
        RECT des{x, y, x + w, y + h};
        HMONITOR targetMon = MonitorFromRect(&des, MONITOR_DEFAULTTONEAREST);
        MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(targetMon, &mi);
        UINT dpi = getMonitorDpiSafe(targetMon, tgt.hwnd);
        int ww = mi.rcWork.right - mi.rcWork.left, wh = mi.rcWork.bottom - mi.rcWork.top;
        const POINT minimum = windowMinimum(tgt, dpi);
        w = std::clamp(w, std::min(ww, int(minimum.x)), ww);
        h = std::clamp(h, std::min(wh, int(minimum.y)), wh);
        x = std::max((int)mi.rcWork.left, std::min(x, (int)mi.rcWork.right - w)); y = std::max((int)mi.rcWork.top, std::min(y, (int)mi.rcWork.bottom - h));
        bool wantsAnim = p->get("animate") ? bArg(p, "animate", true) : g_app.verifyDir.empty();
        startWindowBoundsAnim(tgt, x, y, w, h, bArg(p, "maximized"), wantsAnim);
        return ok();
    }
    if (m == "pdf.print") {
        std::string pp = sArg(p, "pdfPath", g_app.activePdfPath);
        if (!pp.empty() && pp.find('\0') == std::string::npos) {
            std::wstring wp = utf8ToWide(pp), ext = fs::path(wp).extension().wstring();
            std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
            if (ext == L".pdf") ShellExecuteW(slot.hwnd, L"open", wp.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        }
        return ok();
    }
    if (m == "shell.openExternal") {
        std::string url = sArg(p, "url");
        bool safeScheme = url.rfind("https://", 0) == 0 || url.rfind("http://", 0) == 0 || url.rfind("mailto:", 0) == 0;
        bool safeChars = url.size() <= 2048 && std::all_of(url.begin(), url.end(), [](unsigned char c) { return c >= 0x21 && c <= 0x7E && c != '"' && c != '<' && c != '>'; });
        if (!safeScheme || !safeChars) return sendError(slot, id, "Blocked unsafe external URL");
        ShellExecuteW(slot.hwnd, L"open", utf8ToWide(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        return ok();
    }

    if (m == "file.watch") {
        std::string fp = sArg(p, "path");
        auto& tree = g_app.dependencies;
        auto owner = utf8ToWide(fp);
        std::replace(owner.begin(), owner.end(), L'/', L'\\');
        if (const auto* deps = p ? p->get("dependencies") : nullptr) {
            Json result = Json::object();
            result["ok"] = slot.role == "editor" && !owner.empty() && owner == tree.owner &&
                tree.configure(wArg(p, "dependencyRoot"), *deps, [owner](const std::wstring& file) {
                    Json ev = Json::object();
                    ev["path"] = wideToUtf8(file);
                    ev["owner"] = wideToUtf8(owner);
                    ev["dependency"] = true;
                    ev["overflow"] = file.empty();
                    emitEvent(g_app.editorWin, "file.externalChanged", ev);
                });
            return reply(result);
        }
        if (tree.owner != owner || owner.empty()) {
            tree.reset();
            tree.owner = std::move(owner);
        }
        bool isSync = bArg(p, "isSync", false);
        if (fp.empty()) g_app.fileWatcher.stop();
        else g_app.fileWatcher.watch(utf8ToWide(fp),
            [](const std::wstring& cp, const WIN32_FILE_ATTRIBUTE_DATA* meta) { Json ev = Json::object(); ev["path"] = wideToUtf8(cp); ev["stat"] = meta ? statFileJsonFromData(*meta) : statFileJson(cp); emitEvent(g_app.editorWin, "file.externalChanged", ev); },
            isSync,
            [](const std::wstring& conflictP) { Json ev = Json::object(); ev["path"] = wideToUtf8(conflictP); ev["name"] = wideToUtf8(fs::path(conflictP).filename().wstring()); emitEvent(g_app.editorWin, "file.conflictDetected", ev); });
        return ok();
    }
    if (m == "file.openDialog" || m == "file.saveDialog") {
        bool sv = (m == "file.saveDialog"); Json r = Json::object();
        r["path"] = wideToUtf8(showFileDialog(slot.hwnd, sv, sv ? wArg(p, "defaultName", "untitled.tex") : L"", isEnUiFromSettings(), bArg(p, "ipad")));
        return reply(r);
    }
    if (m == "file.read") {
        Json r;
        std::string err;
        HANDLE file = INVALID_HANDLE_VALUE;
        if (p && (p->get("approvedWorkspaceDir") || p->get("validateOnly"))) {
            if (slot.role != "editor") return sendError(slot, id, "Editor only");
            file = g_localAgent.openPaperSource(*p);
            if (file == INVALID_HANDLE_VALUE) return sendError(slot, id, "Path outside approved workspace or inaccessible");
            if (bArg(p,"validateOnly",false)) {
                CloseHandle(file);
                r["ok"] = true;
                r["path"] = sArg(p,"path");
                return reply(r);
            }
        }
        else if (p && p->get("renameProjectDir")) {
            if (slot.role != "editor") return sendError(slot, id, "Editor only");
            file = openRenameSource(wArg(p, "renameProjectDir"), wArg(p, "path"));
            if (file == INVALID_HANDLE_VALUE) return sendError(slot, id, "Cannot read project source");
        }
        if (!buildFileReadJson(wArg(p, "path"), r, err, file)) return sendError(slot, id, err);
        if (file != INVALID_HANDLE_VALUE) r["ok"] = true;
        return reply(r);
    }
    if (m == "file.write") {
        std::wstring wp = wArg(p, "path"); std::string content = sArg(p, "content"), expSha = sArg(p, "expectedSha256");
        if (!p || !p->get("content") || p->get("content")->type != Json::String || !sourceUtf8(content))
            return sendError(slot, id, "TEXLINE_SOURCE_ENCODING");
        const auto ext = fs::path(wp).extension().wstring();
        const bool manuscript = !_wcsicmp(ext.c_str(), L".tex") || !_wcsicmp(ext.c_str(), L".ltx") ||
            !_wcsicmp(ext.c_str(), L".bib") || !_wcsicmp(ext.c_str(), L".sty") || !_wcsicmp(ext.c_str(), L".cls");
        bool bom = bArg(p, "preserveBom"), failEx = expSha == "__ABSENT__" ||
            (expSha.empty() && manuscript);
        auto conflict = [&](const std::string& sha = "") { Json r = Json::object(); r["ok"] = false; r["conflict"] = true; r["stat"] = statFileJson(wp); if (!sha.empty() || !failEx) r["currentSha256"] = sha; reply(r); };
        std::string err, actualSha; bool exConf = false;
        if (!writeFileUtf8Atomic(wp, content, err, bom, failEx, &exConf, failEx ? "" : expSha, &actualSha)) return exConf ? conflict(actualSha) : sendError(slot, id, err);
        Json r = Json::object(); r["ok"] = true; r["sha256"] = sha256Hex(bom ? (std::string("\xEF\xBB\xBF", 3) + content) : content); r["stat"] = statFileJson(wp);
        return reply(r);
    }
    if (m == "file.stat") return reply(statFileJson(wArg(p, "path")));
    if (m == "file.statMany") {
        const Json* paths = p ? p->get("paths") : nullptr;
        if (!paths || paths->type != Json::Array || paths->arr.size() > 96)
            return sendError(slot, id, "Invalid file metadata request");
        Json items = Json::array();
        items.arr.reserve(paths->arr.size());
        for (const auto& path : paths->arr) items.push(statFileJson(utf8ToWide(path.asString())));
        return reply(items);
    }
    if (m == "file.revealInExplorer") { if (std::string fp = sArg(p, "path"); !fp.empty()) ShellExecuteW(slot.hwnd, L"open", L"explorer.exe", (L"/select,\"" + utf8ToWide(fp) + L"\"").c_str(), nullptr, SW_SHOWNORMAL); return ok(); }
    if (m == "project.listFiles") return reply(listProjectFilesJson(wArg(p, "dir")));
    if (m == "project.listFigures") { Json r = Json::object(); r["ok"] = true; r["files"] = listFigureFiles(wArg(p, "docDir")); return reply(r); }
    if (m == "file.pickImages") return reply(showPickImagesDialog(slot.hwnd, isEnUiFromSettings()));
    if (m == "file.pickFolder") return reply(showPickFolderDialog(slot.hwnd, wArg(p, "title"), isEnUiFromSettings()));
    if (m == "file.copyAssetToFigures") return reply(copyAssetToFigures(wArg(p, "docDir"), wArg(p, "srcFile")));
    if (m == "file.saveClipboardImage") return reply(saveClipboardImageToFigures(wArg(p, "docDir"), sArg(p, "base64Data"), sArg(p, "ext", "png")));
    if (m == "file.exportCopy") return reply(copyExportFile(wArg(p, "srcPath"), wArg(p, "dstPath"), bArg(p, "overwrite")));
    if (m == "file.create") return reply(projectCreateFile(wArg(p, "path"), sArg(p, "content")));
    if (m == "file.renameMove") return reply(projectRenameMove(wArg(p, "oldPath"), wArg(p, "newPath")));
    if (m == "file.copy") return reply(projectCopyFile(wArg(p, "srcPath"), wArg(p, "dstPath")));
    if (m == "file.delete") return reply(projectDeleteFile(wArg(p, "path")));
    if (m == "file.isDropboxPath") {
        std::vector<std::wstring> customDirs;
        if (p && p->get("customDirs") && p->get("customDirs")->type == Json::Array) {
            for (const auto& it : p->get("customDirs")->arr) {
                std::string s = it.asString();
                if (!s.empty()) customDirs.push_back(utf8ToWide(s));
            }
        }
        return reply(detectSyncFolderInfo(wArg(p, "path"), customDirs));
    }
    if (m == "file.listConflictCopies") return reply(listConflictCopies(wArg(p, "path")));
    if (m == "file.archiveConflictCopy") return reply(archiveConflictCopy(wArg(p, "conflictPath"), wArg(p, "workDir"), g_app.userDataDir, wArg(p, "activeTexPath"), sArg(p, "expectedSha256")));

    if (m == "settings.save") {
        if (!p || p->type != Json::Object) return sendError(slot, id, "Invalid settings payload");
        Json merged = Json::object(), delta = Json::object();
        bool replaceAll = bArg(p, "__replace", false);
        std::string err;
        {
            std::lock_guard<std::mutex> lk(g_settingsMu);
            if (g_app.preloadCached.settings.type == Json::Object) merged = g_app.preloadCached.settings;
            const Json* patchObj = (p->get("__patch") && p->get("__patch")->type == Json::Object) ? p->get("__patch") : p;
            if (replaceAll) merged = Json::object();
            for (const auto& kv : patchObj->obj) {
                if (kv.first == "__replace" || kv.first == "__patch") continue;
                merged[kv.first] = kv.second;
                delta[kv.first] = kv.second;
            }
            std::error_code ec; fs::create_directories(fs::path(g_app.settingsPath).parent_path(), ec);
            if (!writeFileUtf8Atomic(g_app.settingsPath, merged.dump(), err)) {
                return sendError(slot, id, err.empty() ? "Failed to save settings" : err);
            }
            g_app.preloadCached.settings = merged;
        }
        bool darkMode = false; COLORREF capColor = RGB(247, 248, 250);
        resolveThemeChromeFromSettings(merged, darkMode, capColor);
        applyWindowThemeChrome(g_app.editorWin.hwnd, darkMode, capColor);
        applyWindowThemeChrome(g_app.pdfWin.hwnd, darkMode, capColor);
        g_app.mapWin.startColor = darkMode ? capColor : RGB(255, 255, 255);
        applyWindowThemeChrome(g_app.mapWin.hwnd, darkMode, capColor);
        if (g_app.mapWin.ready) emitEvent(g_app.mapWin, "settings.updated", replaceAll ? merged : delta);
        WindowSlot& other = (slot.role == "editor") ? g_app.pdfWin : g_app.editorWin;
        if (other.hwnd && other.ready) emitEvent(other, "settings.updated", replaceAll ? merged : delta);
        return reply(merged);
    }
    if (m == "tool.runCustomCommand") {
        std::string exe = sArg(p, "executable");
        if (exe.empty() || exe.size() > 512 || exe.find('\0') != std::string::npos || exe.find('\n') != std::string::npos || exe.find('\r') != std::string::npos) {
            return sendError(slot, id, "Invalid executable path");
        }
        std::wstring wd = wArg(p, "workDir");
        std::error_code ec;
        if (!wd.empty()) {
            if (!fs::is_directory(wd, ec)) return sendError(slot, id, "Working directory does not exist");
            DWORD wa = GetFileAttributesW(wd.c_str());
            if (wa != INVALID_FILE_ATTRIBUTES && (wa & FILE_ATTRIBUTE_REPARSE_POINT)) return sendError(slot, id, "Unsafe symlink working directory");
        }
        std::wstring exeW = utf8ToWide(exe);
        if (exeW.find_first_of(L"\\/") != std::wstring::npos && fs::path(exeW).is_relative() && !wd.empty()) {
            fs::path joined = (fs::path(wd) / fs::path(exeW)).lexically_normal();
            std::wstring relCheck = joined.lexically_relative(fs::path(wd)).wstring();
            if (relCheck.empty() || relCheck.rfind(L"..", 0) == 0) return sendError(slot, id, "Executable path escapes project directory");
            exeW = joined.wstring();
        }
        std::vector<std::wstring> args;
        std::wstring stemLow = fs::path(exeW).filename().wstring();
        std::transform(stemLow.begin(), stemLow.end(), stemLow.begin(), ::towlower);
        if (stemLow == L"git" || stemLow == L"git.exe") {
            args.push_back(L"-c"); args.push_back(L"core.hooksPath=NUL");
            args.push_back(L"-c"); args.push_back(L"core.fsmonitor=false");
        }
        if (p && p->get("args") && p->get("args")->type == Json::Array) {
            for (const auto& it : p->get("args")->arr) args.push_back(utf8ToWide(it.asString()));
        }
        std::string stdinStr = sArg(p, "stdin");
        if (stdinStr.size() > 8 * 1024 * 1024) return sendError(slot, id, "Command stdin exceeds 8 MB limit");
        // Reject invalid UTF-8 stdin (e.g. unpaired surrogates)
        if (!stdinStr.empty()) {
            size_t i = 0, n = stdinStr.size();
            while (i < n) {
                unsigned char c = (unsigned char)stdinStr[i];
                if (c < 0x80) { i++; continue; }
                size_t need = ((c & 0xE0) == 0xC0) ? 1 : ((c & 0xF0) == 0xE0) ? 2 : ((c & 0xF8) == 0xF0) ? 3 : 9;
                if (need == 9 || i + need >= n) return sendError(slot, id, "Command stdin is not valid UTF-8");
                uint32_t cp = c & (need == 1 ? 0x1F : need == 2 ? 0x0F : 0x07);
                for (size_t k = 1; k <= need; k++) {
                    unsigned char b = (unsigned char)stdinStr[i + k];
                    if ((b & 0xC0) != 0x80) return sendError(slot, id, "Command stdin is not valid UTF-8");
                    cp = (cp << 6) | (b & 0x3F);
                }
                if ((need == 1 && cp < 0x80) || (need == 2 && (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF))) || (need == 3 && (cp < 0x10000 || cp > 0x10FFFF))) {
                    return sendError(slot, id, "Command stdin is not valid UTF-8");
                }
                i += need + 1;
            }
        }
        DWORD timeoutMs = (DWORD)std::max(1000, std::min(60000, iArg(p, "timeoutMs", 20000)));
        return runAsyncRpc(slot, id, [exeW = std::move(exeW), args = std::move(args), wd = std::move(wd), in = std::move(stdinStr), timeoutMs]() {
            return runProcessArgs(exeW, args, wd, in, timeoutMs);
        });
    }
    if (m == "project.readLocalSnippets") {
        std::wstring docDir = wArg(p, "docDir");
        Json r = Json::object(); r["exists"] = false; r["ok"] = true; r["content"] = "";
        if (docDir.empty()) return reply(r);
        std::error_code ec;
        fs::path dirP(docDir);
        if (!fs::is_directory(dirP, ec)) return reply(r);
        DWORD da = GetFileAttributesW(dirP.c_str());
        if (da != INVALID_FILE_ATTRIBUTES && (da & FILE_ATTRIBUTE_REPARSE_POINT)) { r["ok"] = false; r["error"] = "Refused symlink project directory"; return reply(r); }
        fs::path snipP = dirP / L".texline-snippets.json";
        if (!fs::exists(snipP, ec)) return reply(r);
        DWORD fa = GetFileAttributesW(snipP.c_str());
        if (fa == INVALID_FILE_ATTRIBUTES || (fa & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))) { r["ok"] = false; r["error"] = "Refused non-regular or symlink snippet pack"; return reply(r); }
        auto fsz = fs::file_size(snipP, ec);
        if (ec || fsz > 512 * 1024) { r["exists"] = true; r["ok"] = false; r["error"] = "Project snippet pack exceeds 512 KB"; return reply(r); }
        std::string content, err;
        if (!readFileUtf8(snipP.wstring(), content, err)) { r["exists"] = true; r["ok"] = false; r["error"] = err; return reply(r); }
        // Validate strict UTF-8
        bool utf8Ok = true;
        for (size_t i = 0; i < content.size(); ) {
            unsigned char c = (unsigned char)content[i];
            if (c < 0x80) { i++; continue; }
            size_t need = ((c & 0xE0) == 0xC0) ? 1 : ((c & 0xF0) == 0xE0) ? 2 : ((c & 0xF8) == 0xF0) ? 3 : 9;
            if (need == 9 || i + need >= content.size()) { utf8Ok = false; break; }
            uint32_t cp = c & (need == 1 ? 0x1F : need == 2 ? 0x0F : 0x07);
            for (size_t k = 1; k <= need; k++) {
                unsigned char b = (unsigned char)content[i + k];
                if ((b & 0xC0) != 0x80) { utf8Ok = false; break; }
                cp = (cp << 6) | (b & 0x3F);
            }
            if (!utf8Ok || (need == 1 && cp < 0x80) || (need == 2 && (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF))) || (need == 3 && (cp < 0x10000 || cp > 0x10FFFF))) { utf8Ok = false; break; }
            i += need + 1;
        }
        if (!utf8Ok) { r["exists"] = true; r["ok"] = false; r["error"] = "Project snippet pack is not valid UTF-8"; return reply(r); }
        r["exists"] = true; r["ok"] = true; r["content"] = std::move(content);
        return reply(r);
    }
    if (m == "store.readJson") {
        fs::path full; if (!resolveSafeStorePath(g_app.userDataDir, sArg(p, "relPath"), full)) return sendError(slot, id, "Invalid store path");
        std::string c, err, sha; Json r = Json::object(), parsed; std::error_code ec;
        if (!fs::exists(full, ec)) {
            r["exists"] = false; r["status"] = "missing"; r["data"] = Json(nullptr);
        } else if (!readFileUtf8(full.wstring(), c, err, nullptr, &sha)) {
            r["exists"] = true; r["status"] = "io_error"; r["error"] = err; r["data"] = Json(nullptr);
        } else if (!Json::parse(c, parsed)) {
            r["exists"] = true; r["status"] = "parse_error"; r["error"] = "Invalid JSON"; r["data"] = Json(nullptr);
        } else {
            r["exists"] = true; r["status"] = "ok"; r["sha256"] = std::move(sha); r["data"] = std::move(parsed);
        }
        return reply(r);
    }
    if (m == "store.writeJson") {
        fs::path full; if (!resolveSafeStorePath(g_app.userDataDir, sArg(p, "relPath"), full)) return sendError(slot, id, "Invalid store path");
        std::error_code ec; fs::create_directories(full.parent_path(), ec);
        if (!resolveSafeStorePath(g_app.userDataDir, sArg(p, "relPath"), full)) return sendError(slot, id, "Unsafe store path");
        const Json* data = p ? p->get("data") : nullptr;
        std::string dumped = data ? data->dump() : "null";
        if (dumped.size() > 2 * 1024 * 1024) return sendError(slot, id, "Store JSON payload exceeds 2 MB limit");
        std::string expSha = sArg(p, "expectedSha256");
        bool failEx = (expSha == "__ABSENT__");
        std::string err, actualSha; bool exConf = false;
        if (!writeFileUtf8Atomic(full.wstring(), dumped, err, false, failEx, &exConf, failEx ? "" : expSha, &actualSha)) {
            return sendError(slot, id, exConf ? "Store file changed concurrently" : err);
        }
        return ok();
    }

    if (m == "tex.historyCancel") {
        if (slot.role != "editor") return sendError(slot, id, "Editor only");
        if (!g_app.history || g_app.history->ticket != sArg(p, "ticket")) return ok();
        g_app.history->cancel();
        return runAsyncRpc(slot, id, [old = std::move(g_app.history)]() mutable {
            old.reset();
            Json res = Json::object(); res["ok"] = true; return res;
        });
    }
    if (m == "tex.historyPreview") {
        const auto ticket = sArg(p, "ticket");
        if (!p || slot.role != "editor" || g_app.compiler.isRunning() || ticket.empty() || ticket.size() > 80)
            return sendError(slot, id, "Preview unavailable");
        if (g_app.history) g_app.history->cancel();
        auto previous = std::move(g_app.history);
        g_app.previews.cancel(true);
        g_app.history = std::make_shared<HistoryPreview>(ticket);
        return runAsyncRpc(slot, id, [job = g_app.history, previous = std::move(previous),
            ud = g_app.userDataDir, file = wArg(p, "filePath"), source = sArg(p, "texSource"),
            engine = sArg(p, "engine")]() mutable {
            previous.reset();
            return job->render(snapshotTexTools(), ud, file, source, engine);
        });
    }
    if (m == "tex.preview.release") { g_app.previews.cancel(true); return ok(); }
    if (m == "tex.preview.cancel") { g_app.previews.cancel(false); return ok(); }
    if (m == "tex.preview.prepare" || m == "tex.preview.request") {
        if (!p || slot.role != "editor" || g_app.compiler.isRunning()) return sendError(slot, id, "Preview unavailable");
        if (m == "tex.preview.request") return reply(g_app.previews.request(*p));
        const auto root = wArg(p, "filePath");
        const bool isolated = bArg(p, "isolateCache", false) || isSyncDirFromSettings(fs::path(root).parent_path().wstring());
        return reply(g_app.previews.prepare(snapshotTexTools(), root, g_app.userDataDir, isolated, *p,
            [](const std::string& event, const Json& payload) { emitEvent(g_app.editorWin, event, payload); }));
    }
    if (m == "tex.compile") {
        if (g_app.history) g_app.history->cancel();
        std::string fp = sArg(p, "filePath"); if (fp.empty()) return sendError(slot, id, "Please save the file before compiling");
        std::wstring fpW = utf8ToWide(fp);
        std::wstring projDir = wArg(p, "projectDir");
        if (!projDir.empty()) {
            std::error_code ec;
            fs::path baseP = fs::path(projDir).lexically_normal(), tgtP = fs::path(fpW).lexically_normal();
            fs::path relP = tgtP.lexically_relative(baseP);
            std::wstring relW = relP.wstring();
            if (relW.empty() || relW == L"." || relW.rfind(L"..", 0) == 0 || relP.is_absolute()) {
                return sendError(slot, id, "Profile root escapes project directory");
            }
            fs::path cur = baseP;
            for (const auto& seg : relP) {
                cur /= seg;
                DWORD fa = GetFileAttributesW(cur.c_str());
                if (isRedirectingReparsePointAttrW(cur.wstring(), fa)) {
                    return sendError(slot, id, "Profile root traverses a symlink or junction");
                }
            }
        }
        TexToolchain tc = snapshotTexTools();
        tc.trialXeTeX = slot.role == "editor" && bArg(p, "trialXeTeX", false) && trialEngineAvailable();
        bool isoCache = bArg(p, "isolateCache", false) || isSyncDirFromSettings(fs::path(fpW).parent_path().wstring());
        bool incSync = p && p->get("includeSynctex") ? bArg(p, "includeSynctex", true) : !isoCache;
        bool started = g_app.compiler.startCompile(tc, fpW, sArg(p, "engine", "auto"), bArg(p, "writeBack", true),
            g_app.userDataDir, isoCache, incSync,
            [](const std::string& ch) { Json ev = Json::object(); ev["chunk"] = ch; emitEvent(g_app.editorWin, "compile.log", ev); },
            [](const CompileResult& r) {
                Json se = Json::object(); se["compiling"] = false; emitEventAll("compile.state", se);
                Json ev = Json::object(), ds = Json::array();
                ev["ok"] = r.ok; ev["cancelled"] = r.cancelled; ev["exitCode"] = r.exitCode; ev["durationMs"] = r.durationMs;
                ev["engine"] = r.engine; ev["rootPath"] = r.rootPath; ev["pdfPath"] = r.pdfPath;
                if (!r.trialBackend.empty()) ev["trialBackend"] = r.trialBackend;
                if (!r.trialBibBackend.empty()) ev["trialBibBackend"] = r.trialBibBackend;
                if (!g_app.verifyDir.empty()) {
                    ev["trialCheckMs"] = r.trialCheckMs;
                    ev["texProcessMs"] = r.texProcessMs;
                }
                ev["localPdfPath"] = r.localPdfPath; ev["syncPdfPath"] = r.syncPdfPath;
                ev["cacheDir"] = r.cacheDir; ev["wroteBack"] = r.wroteBack;
                ev["log"] = r.log; ev["passes"] = r.passes; ev["bibTool"] = r.bibTool;
                for (const auto& d : r.diagnostics) { Json it = Json::object(); it["file"] = d.file; it["line"] = d.line; it["severity"] = d.severity; it["message"] = d.message; ds.push(std::move(it)); }
                ev["diagnostics"] = std::move(ds); emitEvent(g_app.editorWin, "compile.done", ev);
            },
            [](const CompilePhaseEvent& pev) {
                Json pe = Json::object();
                pe["compiling"] = true;
                pe["phase"] = pev.phase;
                pe["rawPhase"] = pev.rawPhase;
                pe["pass"] = pev.pass;
                pe["tool"] = pev.tool;
                pe["engine"] = pev.engine;
                emitEventAll("compile.phase", pe);
                Json ps = Json::object();
                ps["compiling"] = true;
                ps["phase"] = pev.rawPhase;
                ps["stage"] = pev.phase;
                ps["pass"] = pev.pass;
                ps["tool"] = pev.tool;
                ps["engine"] = pev.engine;
                emitEventAll("compile.state", ps);
            },
            [](const std::wstring& resolvedDir) { return isSyncDirFromSettings(resolvedDir); },
            false, wArg(p, "approvedWorkspaceDir"), g_app.previews.beginCompile());
        Json res = Json::object(); res["started"] = started; return reply(res);
    }
    if (m == "tex.stop") { g_app.compiler.stopCompile(); stopRemoteCompileSsh(); return ok(); }
    if (m == "tex.cleanCache") { g_app.previews.cancel(true); return reply(cleanTexCache(wArg(p, "docDir"), g_app.userDataDir)); }
    if (m == "tex.publishPdf") return runAsyncRpc(slot, id, [lp = wArg(p, "localPdfPath"), rt = wArg(p, "rootTexPath"), ud = g_app.userDataDir, inc = bArg(p, "includeSynctex", false), iso = bArg(p, "isolateCache", true)]() {
        return publishLocalPdfToSyncDir(lp, rt, ud, inc, iso);
    });
    if (m == "tex.getLastPublishedSnapshot") return reply(getLastPublishedSnapshot(wArg(p, "rootTexPath"), g_app.userDataDir, bArg(p, "isolateCache", true)));
    if (m == "tex.remoteTest") {
        bool allowTest = isRemoteCompileEnabledInSettings() || bArg(p, "allowWhenDisabled", false);
        if (!allowTest) { Json r = Json::object(); r["ok"] = false; r["error"] = "Remote SSH Compilation extension is disabled"; return reply(r); }
        return runAsyncRpc(slot, id, [h = sArg(p, "host"), pt = iArg(p, "port", 22), rr = sArg(p, "remoteRoot"), eng = sArg(p, "engine", "xelatex")]() {
            return remoteTestSsh(h, pt, rr, eng);
        });
    }
    if (m == "tex.remoteCompile") {
        if (!isRemoteCompileEnabledInSettings()) { Json r = Json::object(); r["ok"] = false; r["error"] = "Remote SSH Compilation extension is disabled"; return reply(r); }
        return runAsyncRpc(slot, id, [af = wArg(p, "filePath"), ud = g_app.userDataDir, h = sArg(p, "host"), pt = iArg(p, "port", 22), rr = sArg(p, "remoteRoot"), eng = sArg(p, "engine", "xelatex"), sm = sArg(p, "syncMode", "shared-cloud")]() {
            return remoteCompileSsh(af, ud, h, pt, rr, eng, sm);
        });
    }
    if (m == "tex.compileSnippet") return runAsyncRpc(slot, id, [wd = wArg(p, "workDir"), src = sArg(p, "texSource"), eng = sArg(p, "engine", "xelatex"), tag = sArg(p, "jobTag", "snippet"), bn = sArg(p, "baseName", "preview"), ud = g_app.userDataDir, iso = bArg(p, "isolateCache", false) || isSyncDirFromSettings(wArg(p, "workDir"))]() { return compileTempTexToPdf(snapshotTexTools(), wd, src, eng, tag, bn, ud, iso); });
    if (m == "tex.diagnoseEnv") return runAsyncRpc(slot, id, []() { return diagnoseEnvironment(snapshotTexTools()); });
    if (m == "tex.runLatexDiff") {
        std::wstring wd = wArg(p, "workDir"), np = utf8ToWide(sArg(p, "newPath", sArg(p, "currentPath")));
        std::wstring effWd = wd.empty() ? fs::path(np).parent_path().wstring() : wd;
        bool iso = bArg(p, "isolateCache", false) || isSyncDirFromSettings(effWd);
        bool en = isEnUiFromSettings();
        return runAsyncRpc(slot, id, [wd = std::move(effWd), np = std::move(np), op = wArg(p, "oldPath"), gr = sArg(p, "gitRef"), eng = sArg(p, "engine", sArg(p, "preferredEngine", "auto")), ud = g_app.userDataDir, iso, en]() { return runLatexDiffBuild(snapshotTexTools(), wd, np, op, gr, eng, ud, iso, en); });
    }
    if (m == "tex.formatLatex") return runAsyncRpc(slot, id, [wd = wArg(p, "workDir"), c = sArg(p, "content"), iw = iArg(p, "indentWidth", 2), ud = g_app.userDataDir, iso = bArg(p, "isolateCache", false) || isSyncDirFromSettings(wArg(p, "workDir"))]() { return formatLatexDocument(snapshotTexTools(), wd, c, iw, ud, iso); });
    if (m == "tex.setBinDir") {
        std::wstring dW = wArg(p, "dir");
        return runAsyncRpc(slot, id, [dW = std::move(dW)]() {
            if (!dW.empty()) {
                fs::path d(dW); std::error_code ec;
                auto pick = [&](const wchar_t* n) { fs::path q = d / n; return fs::is_regular_file(q, ec) ? q.wstring() : L""; };
                TexToolchain next; next.binDir = d.wstring();
                next.pdflatex = pick(L"pdflatex.exe"); next.xelatex = pick(L"xelatex.exe");
                next.lualatex = pick(L"lualatex.exe"); next.latexmk = pick(L"latexmk.exe"); next.synctex = pick(L"synctex.exe");
                next.bibtex = pick(L"bibtex.exe"); next.biber = pick(L"biber.exe");
                { std::lock_guard<std::mutex> lk(g_app.toolsMutex); g_app.texTools = std::move(next); g_app.toolsReady = true; }
                g_app.toolsCv.notify_all();
            }
            return diagnoseEnvironment(snapshotTexTools());
        });
    }

    if (m == "git.run") {
        std::vector<std::wstring> args;
        if (p && p->get("args") && p->get("args")->type == Json::Array) for (const auto& it : p->get("args")->arr) args.push_back(utf8ToWide(it.asString()));
        std::string why; if (!isSafeGitArgList(args, why)) return sendError(slot, id, why);
        std::vector<std::wstring> safe = {L"-c", L"core.hooksPath=NUL", L"-c", L"core.fsmonitor=false", L"-c", L"protocol.file.allow=never", L"-c", L"protocol.ext.allow=never"};
        safe.insert(safe.end(), args.begin(), args.end());
        return runAsyncRpc(slot, id, [wd = wArg(p, "workDir"), safe = std::move(safe), in = sArg(p, "stdin")]() { return runProcessArgs(L"git.exe", safe, wd, in, 25000); });
    }
    if (m == "git.clone") return runAsyncRpc(slot, id, [u = sArg(p, "url"), t = wArg(p, "targetDir")]() { return gitSafeClone(u, t); });

    if (m == "collab.readJson") return reply(collabReadJsonFile(wArg(p, "docDir"), sArg(p, "relPath")));
    if (m == "collab.writeJson") return reply(collabWriteJsonFile(wArg(p, "docDir"), sArg(p, "relPath"), sArg(p, "content"), sArg(p, "expectedSha256")));
    if (m == "collab.listProjectFiles") return runAsyncRpc(slot, id, [d = wArg(p, "docDir")]() { return collabListProjectFiles(d); });
    if (m == "collab.readFileBase64") return reply(collabReadFileBase64(wArg(p, "docDir"), sArg(p, "relPath")));
    if (m == "collab.writeFileBase64") return reply(collabWriteFileBase64(wArg(p, "docDir"), sArg(p, "relPath"), sArg(p, "bytesBase64"), sArg(p, "expectedSha256")));
    if (m == "collab.snapshotLatexdiff") {
        Json oldF = (p && p->get("oldFiles")) ? *p->get("oldFiles") : Json::array(), newF = (p && p->get("newFiles")) ? *p->get("newFiles") : Json::array();
        return runAsyncRpc(slot, id, [wd = wArg(p, "workDir"), rr = sArg(p, "rootRelPath"), eng = sArg(p, "engine", "auto"), oldF = std::move(oldF), newF = std::move(newF), ud = g_app.userDataDir, iso = bArg(p, "isolateCache", false) || isSyncDirFromSettings(wArg(p, "workDir"))]() {
            return collabRunSnapshotLatexdiff(snapshotTexTools(), wd, rr, oldF, newF, eng, ud, iso);
        });
    }

    if (m == "agent.credSet") {
        std::string sec = sArg(p, "secret"), err;
        bool saved = credStoreSet(sArg(p, "profileId"), sec, sArg(p, "origin"), err);
        if (!sec.empty()) SecureZeroMemory(sec.data(), sec.size());
        if (p && p->get("secret")) { auto* sp = const_cast<Json*>(p->get("secret")); if (!sp->str.empty()) SecureZeroMemory(sp->str.data(), sp->str.size()); sp->str.clear(); }
        Json r = Json::object(); r["ok"] = saved; if (!saved) r["error"] = err; return reply(r);
    }
    if (m == "agent.credStatus") {
        std::vector<std::string> pids;
        if (p && p->get("profileIds") && p->get("profileIds")->type == Json::Array) for (const auto& it : p->get("profileIds")->arr) pids.push_back(it.asString());
        return reply(credStoreStatusJson(pids));
    }
    if (m == "agent.credDelete") { Json r = Json::object(); r["ok"] = credStoreDelete(sArg(p, "profileId")); return reply(r); }
    if (m == "agent.dpapiSelfTest") return reply(credStoreDpapiSelfTest());
    if (m == "agent.discoverClis") { WindowSlot* sp = &slot; agentDiscoverClisAsync([sp, id](const Json& r) { sendResponse(*sp, id, r); }); return; }
    if (m == "agent.openCliLogin") return reply(agentOpenCliLogin(sArg(p, "cliId")));
    if (m == "agent.runCli") { WindowSlot* sp = &slot; return reply(agentStartCliJob(sArg(p, "jobId"), sArg(p, "cliId"), sArg(p, "prompt"), sArg(p, "model"), sArg(p, "reasoningEffort"), sArg(p, "serviceTier"), [sp](const Json& ev) { emitEvent(*sp, "agent.event", ev); })); }
    if (m == "agent.runHttp") { WindowSlot* sp = &slot; return reply(agentStartHttpJob(sArg(p, "jobId"), sArg(p, "provider"), sArg(p, "profileId"), sArg(p, "baseUrl"), sArg(p, "model"), sArg(p, "systemPrompt"), sArg(p, "userPrompt"), nArg(p, "temperature", 0.2), iArg(p, "maxTokens", 4096), sArg(p, "reasoningEffort"), [sp](const Json& ev) { emitEvent(*sp, "agent.event", ev); })); }
    if (m == "agent.cancel") return reply(agentCancelJob(sArg(p, "jobId")));

    if (m == "lsp.status") return runAsyncRpc(slot, id, []() { return lspStatus(snapshotTexTools()); });
    if (m == "lsp.ensureStarted") { WindowSlot* sp = &slot; return runAsyncRpc(slot, id, [sp, rd = wArg(p, "rootDir")]() { return lspEnsureStarted(snapshotTexTools(), rd, [sp](const Json& ev) { emitEvent(*sp, "lsp.event", ev); }); }); }
    if (m == "lsp.notify") return reply(lspNotify(sArg(p, "method"), (p && p->get("params")) ? *p->get("params") : Json::object()));
    if (m == "lsp.request") { Json lp = (p && p->get("params")) ? *p->get("params") : Json::object(); return runAsyncRpc(slot, id, [lm = sArg(p, "method"), lp = std::move(lp), ms = iArg(p, "timeoutMs", 2500)]() { return lspRequest(lm, lp, ms); }); }
    if (m == "lsp.shutdown") { lspShutdown(); return ok(); }

    if (m == "bib.http") {
        std::string tgt = sArg(p, "target"), body = sArg(p, "body");
        std::wstring host = tgt == "crossref" ? L"api.crossref.org" : tgt == "doi" ? L"doi.org" : tgt == "zotero" ? L"127.0.0.1" : L"";
        if (host.empty()) return sendError(slot, id, "Disallowed HTTP target");
        int port = (tgt == "zotero") ? 23119 : 443; bool https = (tgt != "zotero");
        std::wstring hdrs = L"Accept: " + wArg(p, "accept", "application/json") + L"\r\n" + (body.empty() ? L"" : L"Content-Type: application/json\r\n");
        return runAsyncRpc(slot, id, [host, port, https, mw = wArg(p, "method", "GET"), pw = wArg(p, "path", "/"), body = std::move(body), hdrs]() { return httpRequestJson(host, port, https, mw, pw, body, hdrs); });
    }
    if (m == "synctex.forward") return runAsyncRpc(slot, id, [tp = wArg(p, "texPath"), pp = wArg(p, "pdfPath"), ln = iArg(p, "line", 1), col = iArg(p, "col", 0), ud = g_app.userDataDir]() { return runSynctexForward(snapshotTexTools(), tp, ln, col, pp, ud); });
    if (m == "synctex.inverse" && slot.role == "pdf" && g_ipad.inverse(p)) {
        Json r = Json::object(); r["routed"] = true; return reply(r);
    }
    if (m == "synctex.inverse") return runAsyncRpc(slot, id, [pp = wArg(p, "pdfPath"), pg = iArg(p, "page", 1), x = nArg(p, "x"), y = nArg(p, "y"), fb = wArg(p, "fallbackDocDir"), ud = g_app.userDataDir]() { return runSynctexInverse(snapshotTexTools(), pp, pg, x, y, fb, ud); });
    if (m == "tex.readAuxLabels") return runAsyncRpc(slot, id, [pp = wArg(p, "pdfPath"), dd = wArg(p, "docDir"), ud = g_app.userDataDir]() { return readAuxGroupTexts(pp, dd, ud); });

    if (m == "debug.capturePng") {
        WindowSlot& cs = windowTarget(slot, p);
        if (!g_app.allowCapture || !cs.webview) return sendError(slot, id, "Capture unavailable");
        std::string outPath = sArg(p, "path");
        if (!g_app.verifyDir.empty() && bArg(p, "previewShot", false)) {
            wchar_t folder[32768]{};
            DWORD len = GetEnvironmentVariableW(L"TEXLINE_VERIFY_SHOT_DIR", folder, 32768);
            if (len && len < 32768) outPath = wideToUtf8((fs::path(folder) / L"v22_preview.png").wstring());
        }
        std::wstring wOut = utf8ToWide(outPath); std::error_code ec; fs::create_directories(fs::path(wOut).parent_path(), ec);
        IStream* stream = nullptr;
        if (FAILED(SHCreateStreamOnFileEx(wOut.c_str(), STGM_WRITE | STGM_CREATE | STGM_SHARE_DENY_WRITE, FILE_ATTRIBUTE_NORMAL, TRUE, nullptr, &stream)) || !stream) return sendError(slot, id, "Failed to create output PNG stream");
        WindowSlot* sp = &slot;
        auto* h = new ComHandler<ICoreWebView2CapturePreviewCompletedHandler, HRESULT>(IID_ICoreWebView2CapturePreviewCompletedHandler, [sp, id, stream, outPath](HRESULT hr) -> HRESULT {
            stream->Commit(STGC_DEFAULT); stream->Release();
            if (SUCCEEDED(hr)) { Json r = Json::object(); r["ok"] = true; r["path"] = outPath; sendResponse(*sp, id, r); } else sendError(*sp, id, "CapturePreview failed");
            return S_OK;
        });
        cs.webview->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, stream, h); h->Release(); return;
    }
    if (m == "debug.writeText") {
        if (!g_app.allowCapture) return sendError(slot, id, "Capture disabled");
        std::wstring wp = wArg(p, "path"); std::error_code ec; fs::create_directories(fs::path(wp).parent_path(), ec);
        std::string err; return writeFileUtf8Atomic(wp, sArg(p, "text"), err) ? ok() : sendError(slot, id, err);
    }
    sendError(slot, id, "Unknown method: " + m);
}

static bool isAllowedAppNavigationUriW(const std::wstring& rawUri) {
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
            unsigned port = 0;
            size_t digits = 0;
            while (pos < low.size() && low[pos] >= L'0' && low[pos] <= L'9' && digits < 5) {
                port = port * 10U + (unsigned)(low[pos] - L'0');
                ++pos;
                ++digits;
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

static void attachWebViewToSlot(WindowSlot& slot) {
    if (!g_app.env || !slot.hwnd) return;
    WindowSlot* sp = &slot;
    uint64_t expectedGen = slot.generation.load();
    auto* ch = new ComHandler<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT, ICoreWebView2Controller*>(
        IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, [sp, expectedGen](HRESULT chr, ICoreWebView2Controller* ctrl) -> HRESULT {
            if (FAILED(chr) || !ctrl) {
                failWakeLater(*sp,expectedGen);
                if (sp->role == "map" && sp->hwnd && sp->generation == expectedGen)
                    PostMessageW(sp->hwnd, WM_CLOSE, 0, 0);
                return chr;
            }
            if (g_app.shuttingDown.load() || !sp->hwnd || sp->generation.load() != expectedGen || sp->controller) {
                ctrl->Close();
                return S_OK;
            }
            sp->controller = ctrl; ctrl->AddRef();
            ICoreWebView2Controller2* c2 = nullptr;
            if (SUCCEEDED(ctrl->QueryInterface(IID_ICoreWebView2Controller2, (void**)&c2)) && c2) {
                COLORREF bg = sp->startColor;
                c2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{255, GetRValue(bg), GetGValue(bg), GetBValue(bg)});
                c2->Release();
            }
            if (FAILED(ctrl->get_CoreWebView2(&sp->webview)) || !sp->webview) {
                failWakeLater(*sp,expectedGen);
                if (sp->role == "map") PostMessageW(sp->hwnd, WM_CLOSE, 0, 0);
                return E_FAIL;
            }
            ICoreWebView2Settings* st = nullptr;
            if (SUCCEEDED(sp->webview->get_Settings(&st)) && st) {
                st->put_AreDefaultContextMenusEnabled(FALSE); st->put_IsStatusBarEnabled(FALSE); st->put_IsZoomControlEnabled(FALSE);
                st->put_IsBuiltInErrorPageEnabled(FALSE); st->put_AreDevToolsEnabled(g_app.allowCapture ? TRUE : FALSE); st->Release();
            }
            ICoreWebView2_3* wv3 = nullptr;
            if (SUCCEEDED(sp->webview->QueryInterface(IID_ICoreWebView2_3, (void**)&wv3)) && wv3) { wv3->SetVirtualHostNameToFolderMapping(L"texline.app", g_app.distDir.c_str(), COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW); wv3->Release(); }
            sp->webview->AddWebResourceRequestedFilter(L"https://texline.pdf/*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
            sp->webview->AddWebResourceRequestedFilter(L"https://texline.asset/*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
            EventRegistrationToken tok{};
            auto* rh = new ComHandler<ICoreWebView2WebResourceRequestedEventHandler, ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs*>(
                IID_ICoreWebView2WebResourceRequestedEventHandler, [sp,expectedGen](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT {
                    if(sp->generation!=expectedGen||!g_app.env||g_app.shuttingDown)return S_OK;
                    ICoreWebView2WebResourceRequest* req = nullptr; if (FAILED(args->get_Request(&req)) || !req) return S_OK;
                    LPWSTR uriW = nullptr; req->get_Uri(&uriW); req->Release(); if (!uriW) return S_OK;
                    std::string uri = wideToUtf8(uriW), fp; CoTaskMemFree(uriW);
                    if (native_preview::serve(uri,args)) return S_OK;
                    if (auto pos = uri.find("path="); pos != std::string::npos) { size_t s = pos + 5, e = uri.find('&', s); fp = urlDecode(uri.substr(s, e == std::string::npos ? e : e - s)); }
                    bool hasNul = (fp.find('\0') != std::string::npos);
                    std::wstring wf = hasNul ? L"" : utf8ToWide(fp), ext = fs::path(wf).extension().wstring(); std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
                    bool isPdfHost = uri.rfind("https://texline.pdf/", 0) == 0;
                    std::wstring mime;
                    if (hasNul || wf.find(L'\0') != std::wstring::npos) mime.clear();
                    else if (ext == L".pdf") {
                        auto normal = fs::path(wf).lexically_normal().wstring();
                        std::transform(normal.begin(), normal.end(), normal.begin(), ::towlower);
                        const bool preview = uri.starts_with("https://texline.pdf/preview?") ||
                            (normal.find(L"\\v22\\") != std::wstring::npos && normal.find(L"\\previews\\") != std::wstring::npos);
                        if (!preview || (isPdfHost && g_app.previews.allowsPdf(wf))) mime = L"application/pdf";
                    }
                    else if (!isPdfHost && ext == L".png") mime = L"image/png";
                    else if (!isPdfHost && (ext == L".jpg" || ext == L".jpeg")) mime = L"image/jpeg";
                    else if (!isPdfHost && ext == L".svg") mime = L"image/svg+xml";
                    else if (!isPdfHost && ext == L".webp") mime = L"image/webp";
                    else if (!isPdfHost && ext == L".gif") mime = L"image/gif";
                    else if (!isPdfHost && ext == L".bmp") mime = L"image/bmp";
                    IStream* strm = nullptr; ICoreWebView2WebResourceResponse* resp = nullptr;
                    if (mime.empty()) {
                        g_app.env->CreateWebResourceResponse(nullptr, 403, L"Forbidden", L"Access-Control-Allow-Origin: https://texline.app", &resp);
                        if (resp) { args->put_Response(resp); resp->Release(); }
                    } else if (!wf.empty() && SUCCEEDED(SHCreateStreamOnFileEx(wf.c_str(), STGM_READ | STGM_SHARE_DENY_NONE, FILE_ATTRIBUTE_NORMAL, FALSE, nullptr, &strm)) && strm) {
                        std::wstring h = L"Content-Type: " + mime + L"\r\nAccess-Control-Allow-Origin: https://texline.app\r\nCache-Control: no-store";
                        g_app.env->CreateWebResourceResponse(strm, 200, L"OK", h.c_str(), &resp); if (resp) { args->put_Response(resp); resp->Release(); } strm->Release();
                    } else { g_app.env->CreateWebResourceResponse(nullptr, 404, L"Not Found", L"Access-Control-Allow-Origin: https://texline.app", &resp); if (resp) { args->put_Response(resp); resp->Release(); } }
                    return S_OK;
                });
            sp->webview->add_WebResourceRequested(rh, &tok); rh->Release();
            auto* nsh = new ComHandler<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs*>(
                IID_ICoreWebView2NavigationStartingEventHandler, [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                    if (!args) return S_OK;
                    LPWSTR uriW = nullptr;
                    std::wstring uri;
                    if (SUCCEEDED(args->get_Uri(&uriW)) && uriW) { uri = uriW; CoTaskMemFree(uriW); }
                    if (!isAllowedAppNavigationUriW(uri)) args->put_Cancel(TRUE);
                    return S_OK;
                });
            sp->webview->add_NavigationStarting(nsh, &tok); nsh->Release();
            auto* nwh = new ComHandler<ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs*>(
                IID_ICoreWebView2NewWindowRequestedEventHandler, [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                    if (args) args->put_Handled(TRUE);
                    return S_OK;
                });
            sp->webview->add_NewWindowRequested(nwh, &tok); nwh->Release();
            auto* mh = new ComHandler<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs*>(
                IID_ICoreWebView2WebMessageReceivedEventHandler, [sp, expectedGen](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                    if (!sp->hwnd || sp->generation != expectedGen || g_app.shuttingDown) return S_OK;
                    LPWSTR srcW = nullptr; bool trusted = false;
                    if (SUCCEEDED(args->get_Source(&srcW)) && srcW) { trusted = (std::wstring(srcW).rfind(L"https://texline.app/", 0) == 0); CoTaskMemFree(srcW); }
                    if (!trusted) return S_OK;
                    LPWSTR jW = nullptr;
                    if (SUCCEEDED(args->get_WebMessageAsJson(&jW)) && jW) {
                        std::string raw = wideToUtf8(jW); bool isCred = raw.find("agent.credSet") != std::string::npos;
                        if (isCred) SecureZeroMemory(jW, wcslen(jW) * sizeof(wchar_t));
                        CoTaskMemFree(jW); handleRpcMessage(*sp, raw);
                        if (isCred) SecureZeroMemory(raw.data(), raw.size());
                    }
                    return S_OK;
                });
            const HRESULT registered=sp->webview->add_WebMessageReceived(mh, &tok); mh->Release();
            if(FAILED(registered)&&sp==&g_app.editorWin&&parked){
                failWakeLater(*sp,expectedGen);
                return registered;
            }
            sp->lastBounds = {};
            resizeSlot(*sp);
            ctrl->put_IsVisible(!sp->minimized);
            const wchar_t* uri = sp->role == "map" ? L"https://texline.app/index.html?mode=map"
                               : sp->role == "pdf" ? L"https://texline.app/index.html?mode=pdf"
                               : L"https://texline.app/index.html?mode=editor";
            if (FAILED(sp->webview->Navigate(uri))) {
                failWakeLater(*sp,expectedGen);
                if(sp->role=="map")PostMessageW(sp->hwnd, WM_CLOSE, 0, 0);
            }
            return S_OK;
        });
    const HRESULT started = g_app.env->CreateCoreWebView2Controller(slot.hwnd, ch);
    ch->Release();
    if(FAILED(started))failWakeLater(slot,expectedGen);
    if (FAILED(started) && slot.role == "map") DestroyWindow(slot.hwnd);
}

static HWND createNativeWindow(WindowSlot& slot, const wchar_t* title, int x, int y, int w, int h, int showCmd) {
    HWND hwnd = CreateWindowExW(slot.role == "editor" ? WS_EX_ACCEPTFILES : 0, L"TeXlineV2Window", title, WS_OVERLAPPEDWINDOW, x, y, w, h, nullptr, nullptr, g_app.hInstance, &slot);
    if (!hwnd) return nullptr;
    if (g_app.hIconBig) SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(g_app.hIconBig));
    if (g_app.hIconSmall) SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(g_app.hIconSmall));
    DWORD cp = DWMWCP_ROUND_VAL; DwmSetWindowAttribute(hwnd, DWMWA_CORNER_PREF, &cp, sizeof(cp));
    bool darkMode = false; COLORREF capColor = RGB(247, 248, 250);
    { std::lock_guard<std::mutex> lk(g_settingsMu); resolveThemeChromeFromSettings(g_app.preloadCached.settings, darkMode, capColor); }
    if (slot.role == "map") slot.startColor = darkMode ? capColor : RGB(255, 255, 255);
    applyWindowThemeChrome(hwnd, darkMode, capColor);
    MARGINS m{0, 0, 1, 0}; DwmExtendFrameIntoClientArea(hwnd, &m);
    SetWindowPos(hwnd, nullptr, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE);
    ShowWindow(hwnd, showCmd); UpdateWindow(hwnd);
    return hwnd;
}

static void ensurePdfWindowCreated(bool focusWindow,bool dock) {
    if(reader_window::active() && dock!=reader_window::docked) DestroyWindow(g_app.pdfWin.hwnd);
    if(dock && native_preview::enabled()){
        if(g_app.pdfWin.hwnd || !g_app.editorWin.hwnd)return;
        auto& slot=g_app.pdfWin;slot.generation.fetch_add(1);slot.ready=false;
        HWND child=CreateWindowExW(0,L"TeXlineV2Window",L"PDF",WS_CHILD|WS_CLIPSIBLINGS|WS_CLIPCHILDREN,
             0,0,1,1,g_app.editorWin.hwnd,nullptr,g_app.hInstance,&slot);
        if(!child)return;
        { std::lock_guard<std::mutex> guard(g_app.slotHwndMu);slot.hwnd=child; }
        reader_window::docked=true;
        reader_window::attach(child);
        return;
    }
    if (g_app.pdfWin.hwnd) {
        if (IsIconic(g_app.pdfWin.hwnd)) ShowWindow(g_app.pdfWin.hwnd, focusWindow ? SW_RESTORE : SW_SHOWNOACTIVATE);
        else if (!IsWindowVisible(g_app.pdfWin.hwnd)) ShowWindow(g_app.pdfWin.hwnd, focusWindow ? SW_SHOW : SW_SHOWNA);
        if (focusWindow && g_app.verifyDir.empty()) SetForegroundWindow(g_app.pdfWin.hwnd);
        return;
    }
    MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromWindow(g_app.editorWin.hwnd, MONITOR_DEFAULTTONEAREST), &mi);
    int tw = mi.rcWork.right - mi.rcWork.left, th = mi.rcWork.bottom - mi.rcWork.top, pw = std::min(tw / 2, tw - 40);
    g_app.pdfWin.generation.fetch_add(1);
    g_app.pdfWin.ready = false;
    HWND nh = createNativeWindow(g_app.pdfWin, isEnUiFromSettings() ? L"PDF Preview — TeXline" : L"PDF 预览 — TeXline", mi.rcWork.right - pw - 12, mi.rcWork.top + 18, pw, th - 36, focusWindow ? SW_SHOWNORMAL : SW_SHOWNOACTIVATE);
    { std::lock_guard<std::mutex> hlk(g_app.slotHwndMu); g_app.pdfWin.hwnd = nh; }
    if (nh) {
        if(native_preview::enabled())reader_window::attach(nh);
        else attachWebViewToSlot(g_app.pdfWin);
    }
}

static bool ensureMapWindowCreated(bool focus) {
    auto& map = g_app.mapWin;
    if (!g_app.env || !g_app.editorWin.hwnd || g_app.shuttingDown) return false;
    if (map.hwnd && map.forceClose) DestroyWindow(map.hwnd);
    if (map.hwnd) {
        if (IsIconic(map.hwnd)) ShowWindow(map.hwnd, focus ? SW_RESTORE : SW_SHOWNOACTIVATE);
        if (focus && g_app.verifyDir.empty()) SetForegroundWindow(map.hwnd);
        return true;
    }

    // Reopen where the user left the window, unless that display was removed.
    const RECT& saved = g_app.mapBounds;
    HMONITOR mon = IsRectEmpty(&saved) ? nullptr : MonitorFromRect(&saved, MONITOR_DEFAULTTONULL);
    const bool restore = mon != nullptr;
    if (!restore) mon = MonitorFromWindow(g_app.editorWin.hwnd, MONITOR_DEFAULTTONEAREST);
    MONITORINFO mi{sizeof(mi)};
    if (!GetMonitorInfoW(mon, &mi)) return false;
    const auto& work = mi.rcWork;
    const UINT dpi = getMonitorDpiSafe(mon, g_app.editorWin.hwnd);
    const auto minimum = windowMinimum(map, dpi);
    const LONG tw = work.right - work.left, th = work.bottom - work.top;
    LONG width = saved.right - saved.left, height = saved.bottom - saved.top;
    LONG x = saved.left, y = saved.top;
    if (!restore) {
        const LONG pad = MulDiv(12, dpi, 96);
        width = std::min<LONG>(tw - 2 * pad, std::max<LONG>(MulDiv(730, dpi, 96), tw / 3));
        height = std::min<LONG>(th - 2 * pad, MulDiv(860, dpi, 96));
        x = work.right - pad - width;
        y = work.top + (th - height) / 2;
        // Prefer a vacant column over covering the manuscript or its PDF.
        LONG left = work.right, right = work.left;
        for (HWND hwnd : {g_app.editorWin.hwnd, g_app.pdfWin.hwnd}) {
            RECT r{};
            if (!hwnd || !IsWindowVisible(hwnd) || IsIconic(hwnd) || !GetWindowRect(hwnd, &r) ||
                MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL) != mon) continue;
            left = std::min(left, r.left);
            right = std::max(right, r.right);
        }
        const LONG free = std::max(left - work.left, work.right - right);
        if (free >= minimum.x) {
            width = std::min(width, free);
            x = free == work.right - right ? work.right - width : work.left;
        }
    }
    width = std::clamp(width, std::min(minimum.x, tw), tw);
    height = std::clamp(height, std::min(minimum.y, th), th);
    x = std::clamp(x, work.left, work.right - width);
    y = std::clamp(y, work.top, work.bottom - height);
    map.generation.fetch_add(1);
    map.ready = false;
    g_app.mapHandshake = false;
    HWND hwnd = createNativeWindow(map, L"Paper Map — TeXline", x, y, width, height,
        focus ? SW_SHOWNORMAL : SW_SHOWNOACTIVATE);
    if (!hwnd) return false;
    { std::lock_guard<std::mutex> lk(g_app.slotHwndMu); map.hwnd = hwnd; }
    attachWebViewToSlot(map);
    return map.hwnd != nullptr;
}

static LRESULT CALLBACK IpcWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    if (msg == WM_COPYDATA) {
        auto* cds = reinterpret_cast<const COPYDATASTRUCT*>(lParam);
        if (cds && cds->dwData == TXL_COPYDATA_OPEN && cds->cbData <= 32768) {
            if (cds->cbData > 0 && !cds->lpData) return FALSE;
            std::string path;
            if (cds->cbData > 0) {
                path.assign(static_cast<const char*>(cds->lpData), cds->cbData);
                while (!path.empty() && path.back() == '\0') path.pop_back();
                if (path.find('\0') != std::string::npos) return FALSE;
                if (!path.empty() && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path.data(), (int)path.size(), nullptr, 0) <= 0) return FALSE;
            }
            focusEditorHwnd();wakeEditor("ipc");
            if (!path.empty()) {
                double tk = (double)GetTickCount64();
                if (g_app.editorWin.ready.load()) { Json ev = Json::object(); ev["path"] = path; ev["forwardedAtTick"] = tk; emitEvent(g_app.editorWin, "app.openFile", ev); }
                else g_app.pendingOpenFiles.emplace_back(std::move(path), tk);
            }
            return TRUE;
        }
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    auto* slot = reinterpret_cast<WindowSlot*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) { SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW*>(lParam)->lpCreateParams)); return DefWindowProcW(hwnd, msg, wParam, lParam); }
    if (!slot) return DefWindowProcW(hwnd, msg, wParam, lParam);
    if(slot==&g_app.editorWin&&parked&&msg==WM_NCCALCSIZE)return DefWindowProcW(hwnd,msg,wParam,lParam);
    if(slot==&g_app.editorWin){
        if(msg==wakeFailureMessage){abandonWake(wParam);return 0;}
        if(msg==WM_TIMER&&wakeTimer&&wParam==wakeTimer){abandonWake(slot->generation.load());return 0;}
        if(msg==parkMessage){if(parkingApproved){parkingApproved=false;parkEditor(*slot);}return 0;}
        if(parked){
            if(msg==WM_NCHITTEST){
                auto hit=DefWindowProcW(hwnd,msg,wParam,lParam);
                POINT pos{GET_X_LPARAM(lParam),GET_Y_LPARAM(lParam)};ScreenToClient(hwnd,&pos);
                if(hit==HTCLIENT&&pos.y<MulDiv(40,GetDpiForWindow(hwnd),96))return HTCAPTION;
                return hit;
            }
            if(msg==WM_PAINT){paintEmpty(hwnd);return 0;}
            if(msg==WM_LBUTTONDOWN||msg==WM_KEYDOWN){
                wakeEditor(msg==WM_KEYDOWN&&wParam=='O'&&GetKeyState(VK_CONTROL)<0?"open":"new");
                return 0;
            }
            if(msg==WM_APP_POST_JS){
                std::unique_lock lk(slot->queueMutex);
                std::queue<std::string> queued;
                while(!slot->jsQueue.empty()){
                    auto& entry=slot->jsQueue.front();
                    if(queued.size()<16&&entry.find("\"localAgent.request\"")!=std::string::npos)queued.push(std::move(entry));
                    slot->jsQueue.pop();
                }
                std::swap(queued,slot->jsQueue);
                const bool pending=!slot->jsQueue.empty();
                lk.unlock();
                if(pending)wakeEditor("agent");
                return 0;
            }
        }
    }
    if(slot==&g_app.pdfWin&&native_preview::enabled()){
        if(msg==WM_DESTROY){
            Json r=Json::object();r["open"]=false;r["pdfPath"]=wideToUtf8(reader_window::file.wstring());
            r["embedded"]=reader_window::docked;
            reader_window::detach();emitEvent(g_app.editorWin,"pdf.stateChanged",r);
        }else if(msg==WM_CLOSE&&reader_window::docked){
            Json r=Json::object();r["closeDock"]=true;emitEvent(g_app.editorWin,"pdf.stateChanged",r);return 0;
        }
        else if(msg!=WM_CLOSE && msg!=WM_APP_POST_JS && !(msg==WM_TIMER&&wParam==TXL_WIN_ANIM_TIMER)){
            if(reader_window::win==hwnd)return reader_window::dispatch(hwnd,msg,wParam,lParam);
            return DefWindowProcW(hwnd,msg,wParam,lParam);
        }
    }

    switch (msg) {
        case WM_NCCALCSIZE:
            if (wParam == TRUE && !slot->isFullscreen) {
                auto* p = reinterpret_cast<NCCALCSIZE_PARAMS*>(lParam);
                if (IsZoomed(hwnd)) { MONITORINFO mi{sizeof(mi)}; GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi); p->rgrc[0] = mi.rcWork; }
                else { UINT dpi = GetDpiForWindow(hwnd); int fx = GetSystemMetricsForDpi(SM_CXFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi), fy = GetSystemMetricsForDpi(SM_CYFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi); p->rgrc[0].left += fx; p->rgrc[0].right -= fx; p->rgrc[0].bottom -= fy; }
                return 0;
            }
            break;
        case WM_NCACTIVATE: if (!IsIconic(hwnd)) return DefWindowProcW(hwnd, msg, wParam, -1); break;
        case WM_NCHITTEST: {
            LRESULT hit = DefWindowProcW(hwnd, msg, wParam, lParam);
            if (hit == HTCLIENT && !slot->isFullscreen && !IsZoomed(hwnd)) {
                POINT pt{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)}; ScreenToClient(hwnd, &pt);
                int b = MulDiv(5, GetDpiForWindow(hwnd), 96);
                if (pt.y >= 0 && pt.y < b) { RECT rc{}; GetClientRect(hwnd, &rc); return pt.x < b * 2 ? HTTOPLEFT : pt.x > rc.right - b * 2 ? HTTOPRIGHT : HTTOP; }
            }
            return hit;
        }
        case WM_MOVE:
            if (slot->controller && !slot->minimized) slot->controller->NotifyParentWindowPositionChanged();
            break;
        case WM_EXITSIZEMOVE:
            reportChrome(*slot, true);
            break;
        case WM_ENTERSIZEMOVE:
            cancelWindowAnim(*slot);
            break;
        case WM_SYSCOMMAND: {
            WPARAM sc = wParam & 0xFFF0;
            if (sc == SC_MINIMIZE || sc == SC_MAXIMIZE || sc == SC_RESTORE || sc == SC_MOVE || sc == SC_SIZE) cancelWindowAnim(*slot);
            break;
        }
        case WM_TIMER:
            if (wParam == TXL_EMPTY_TIMER) {
                KillTimer(hwnd, TXL_EMPTY_TIMER);
                if (slot->emptyEditor && !slot->minimized) {
                    if (slot->lowMemoryTarget) updateMemoryTarget(*slot, false);
                    else {
                        updateMemoryTarget(*slot, true);
                        if (slot->lowMemoryTarget && !SetTimer(hwnd, TXL_EMPTY_TIMER, 1600, nullptr))
                            updateMemoryTarget(*slot, false);
                    }
                }
                return 0;
            }
            if (wParam == TXL_MINIMIZED_TIMER) {
                KillTimer(hwnd, TXL_MINIMIZED_TIMER);
                if (slot->minimized && IsIconic(hwnd)) updateMemoryTarget(*slot, true);
                return 0;
            }
            if (wParam == TXL_WIN_ANIM_TIMER) { stepWindowBoundsAnim(*slot); return 0; }
            break;
        case WM_SIZE:
            if (wParam == SIZE_MAXIMIZED || wParam == SIZE_MINIMIZED) cancelWindowAnim(*slot);
            if (slot->minimized != (wParam == SIZE_MINIMIZED)) {
                slot->minimized = wParam == SIZE_MINIMIZED;
                KillTimer(hwnd, TXL_EMPTY_TIMER);
                if (slot->minimized) {
                    if (slot->controller) slot->controller->put_IsVisible(FALSE);
                    SetTimer(hwnd, TXL_MINIMIZED_TIMER, 5000, nullptr);
                }
                else {
                    KillTimer(hwnd, TXL_MINIMIZED_TIMER);
                    updateMemoryTarget(*slot, false);
                    resizeSlot(*slot);
                    if (slot->controller) {
                        slot->controller->NotifyParentWindowPositionChanged();
                        slot->controller->put_IsVisible(TRUE);
                    }
                    slot->lastChromeState = -1;
                }
            }
            resizeSlot(*slot);
            reportChrome(*slot);
            return 0;
        case WM_GETMINMAXINFO: {
            UINT dpi = GetDpiForWindow(hwnd);
            POINT minimum = windowMinimum(*slot, dpi);
            MONITORINFO mi{sizeof(mi)};
            if (GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi)) {
                minimum.x = std::min(minimum.x, mi.rcWork.right - mi.rcWork.left);
                minimum.y = std::min(minimum.y, mi.rcWork.bottom - mi.rcWork.top);
            }
            reinterpret_cast<MINMAXINFO*>(lParam)->ptMinTrackSize = minimum;
            return 0;
        }
        case WM_DISPLAYCHANGE:
        case WM_SETTINGCHANGE:
            if (msg == WM_DISPLAYCHANGE || wParam == SPI_SETWORKAREA) PostMessageW(hwnd, WM_APP_CHECK_DISPLAY, 0, 0);
            break;
        case WM_APP_CHECK_DISPLAY: recoverWindowOnDisplayChange(*slot); return 0;
        case WM_DPICHANGED: { cancelWindowAnim(*slot); slot->lastBounds = {}; const RECT* s = reinterpret_cast<const RECT*>(lParam); SetWindowPos(hwnd, nullptr, s->left, s->top, s->right - s->left, s->bottom - s->top, SWP_NOZORDER | SWP_NOACTIVATE); resizeSlot(*slot); return 0; }
        case WM_DROPFILES: {
            HDROP hd = reinterpret_cast<HDROP>(wParam);
            UINT count = DragQueryFileW(hd, 0xFFFFFFFFU, nullptr, 0);
            const UINT limit = std::min<UINT>(count, 64U);
            Json paths = Json::array();
            std::string firstPath;
            for (UINT i = 0; i < limit; ++i) {
                UINT need = DragQueryFileW(hd, i, nullptr, 0);
                if (need == 0 || need > 32767U) continue;
                std::wstring buf(need + 1, L'\0');
                UINT got = DragQueryFileW(hd, i, buf.data(), need + 1);
                if (got == 0) continue;
                buf.resize(got);
                std::string u8 = wideToUtf8(buf);
                if (u8.empty()) continue;
                if (firstPath.empty()) firstPath = u8;
                paths.push(std::move(u8));
            }
            if(parked&&slot==&g_app.editorWin&&!paths.arr.empty()){
                for(auto& path:paths.arr)g_app.pendingOpenFiles.emplace_back(path.asString(),double(GetTickCount64()));
                wakeEditor("ipc");DragFinish(hd);return 0;
            }
            if (!paths.arr.empty()) {
                Json ev = Json::object();
                ev["path"] = firstPath;
                ev["paths"] = std::move(paths);
                emitEvent(*slot, "file.dropped", ev);
            }
            DragFinish(hd);
            return 0;
        }
        case WM_APP_IPAD: g_ipad.drain(); return 0;
        case WM_APP_POST_JS: {
            std::queue<std::string> batch;
            { std::lock_guard<std::mutex> lk(slot->queueMutex); std::swap(batch, slot->jsQueue); }
            while (!batch.empty()) { if (slot->webview) slot->webview->PostWebMessageAsJson(utf8ToWide(batch.front()).c_str()); batch.pop(); }
            return 0;
        }
        case WM_ERASEBKGND: {
            RECT rc{}; GetClientRect(hwnd, &rc);
            HDC dc = reinterpret_cast<HDC>(wParam);
            if (slot->role == "map") {
                COLORREF old = SetDCBrushColor(dc, slot->startColor);
                FillRect(dc, &rc, reinterpret_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
                SetDCBrushColor(dc, old);
            } else FillRect(dc, &rc, g_app.bgBrush);
            return 1;
        }
        case WM_CLOSE:
            if (slot->role == "pdf" || slot->role == "map") { DestroyWindow(hwnd); return 0; }
            if (!slot->forceClose && slot->ready.load() && g_app.verifyDir.empty()) { emitEvent(*slot, "app.beforeClose", Json::object()); return 0; }
            if (g_app.mapWin.hwnd) DestroyWindow(g_app.mapWin.hwnd);
            if (g_app.pdfWin.hwnd) DestroyWindow(g_app.pdfWin.hwnd);
            DestroyWindow(hwnd); return 0;
        case WM_DESTROY:
            KillTimer(hwnd, TXL_MINIMIZED_TIMER);
            KillTimer(hwnd, TXL_EMPTY_TIMER);
            slot->emptyEditor = true;
            slot->lastChromeState = -1;
            slot->minimized = slot->lowMemoryTarget = false;
            cancelWindowAnim(*slot);
            if (slot->role == "map") {
                if (!slot->isFullscreen && !IsIconic(hwnd) && !IsZoomed(hwnd)) {
                    GetWindowRect(hwnd, &g_app.mapBounds);
                } else {
                    WINDOWPLACEMENT wp = slot->prevPlacement;
                    MONITORINFO mi{sizeof(mi)};
                    if ((slot->isFullscreen || GetWindowPlacement(hwnd, &wp)) &&
                        GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi)) {
                        g_app.mapBounds = wp.rcNormalPosition;
                        OffsetRect(&g_app.mapBounds, mi.rcWork.left - mi.rcMonitor.left, mi.rcWork.top - mi.rcMonitor.top);
                    }
                }
                g_app.mapHandshake = false;
                Json ev = Json::object();
                ev["generation"] = double(slot->generation.load());
                emitEvent(g_app.editorWin, "map.closed", ev);
            }
            if (slot->role == "pdf") {
                if (!g_app.pdfWatcherTargetsEditor.load()) g_app.pdfWatcher.stop();
                g_ipad.pdfClosed();
            }
            if (slot->role == "editor") {
                g_app.shuttingDown.store(true);
                livewriting::close();
                g_localAgent.stop();
                g_ipad.stop();
                if (g_app.ipcHwnd) { DestroyWindow(g_app.ipcHwnd); g_app.ipcHwnd = nullptr; }
                if (g_app.history) { g_app.history->cancel(); g_app.history.reset(); }
                g_app.dependencies.reset();
                g_app.fileWatcher.stop(); g_app.pdfWatcher.stop(); g_app.previews.cancel(true); g_app.compiler.stopCompile(); stopRemoteCompileSsh();
            }
            {
                std::lock_guard<std::mutex> hlk(g_app.slotHwndMu);
                slot->generation.fetch_add(1);
                slot->hwnd = nullptr; slot->ready = false; slot->forceClose = false;
                slot->isFullscreen = false; slot->prevStyle = 0;
                slot->prevPlacement = WINDOWPLACEMENT{sizeof(WINDOWPLACEMENT)};
                std::lock_guard<std::mutex> qlk(slot->queueMutex);
                std::queue<std::string> emptyQ;
                std::swap(slot->jsQueue, emptyQ);
            }
            if (native_preview::enabled()) native_preview::released(*slot);
            if (slot->controller) { slot->controller->Close(); slot->controller->Release(); slot->controller = nullptr; }
            if (slot->webview) { slot->webview->Release(); slot->webview = nullptr; }
            if (slot->role == "editor") {
                if (g_app.env) { g_app.env->Release(); g_app.env = nullptr; }
                PostQuitMessage(0);
            }
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, LPWSTR, int nCmdShow) {
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv && argc >= 2 && (wcscmp(argv[1], L"--mcp") == 0 || wcscmp(argv[1], L"ctl") == 0)) {
        int rc = LocalAgentControl::headless(argc, argv);
        LocalFree(argv);
        return rc;
    }
    // Route PDFs before the editor mutex, workspace, compiler and WebView initialization.
    if (argv && texline::web_reader::requested(argc, argv)) {
        int rc = texline::web_reader::run(hInstance, nCmdShow, argc, argv);
        LocalFree(argv);
        return rc;
    }
    g_app.startTickMs = GetTickCount64();
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    g_app.hInstance = hInstance;
    wchar_t modPath[MAX_PATH * 4]{}; GetModuleFileNameW(nullptr, modPath, (DWORD)std::size(modPath));
    g_app.exeDir = fs::path(modPath).parent_path().wstring();
    g_app.distDir = (fs::path(g_app.exeDir) / L"dist").wstring();
    g_app.userDataDir = (fs::path(g_app.exeDir) / L".webview2-data").wstring();
    // Keep installed profiles outside the files owned by the uninstaller.
    std::error_code markerError;
    wchar_t localAppData[MAX_PATH]{};
    if (fs::is_regular_file(fs::path(g_app.exeDir) / L".texline-installed", markerError) &&
        SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, localAppData))) {
        g_app.userDataDir = (fs::path(localAppData) / L"TeXline" / L"User Data").wstring();
    }

    if (argv) {
        for (int i = 1; i < argc; ++i) {
            std::wstring a = argv[i];
            if (a == L"--allow-capture") g_app.allowCapture = true;
            else if (a == L"--verify-dir" && i + 1 < argc) { g_app.verifyDir = argv[++i]; g_app.allowCapture = true; }
            else if (a == L"--user-data-dir" && i + 1 < argc) g_app.userDataDir = argv[++i];
            else if (a == L"--dist-dir" && i + 1 < argc) g_app.distDir = argv[++i];
            else if (a == L"--open" && i + 1 < argc) g_app.initialFile = argv[++i];
            else if (!a.empty() && a[0] != L'-' && g_app.initialFile.empty()) g_app.initialFile = a;
        }
        LocalFree(argv);
    }
    {
        std::error_code ec;
        auto absUd = fs::absolute(fs::path(g_app.userDataDir), ec);
        if (!ec) g_app.userDataDir = absUd.lexically_normal().wstring();
        if (!g_app.initialFile.empty()) {
            auto abs = fs::absolute(fs::path(g_app.initialFile), ec);
            if (!ec) g_app.initialFile = abs.lexically_normal().wstring();
        }
    }
    g_app.ipcName = profileIpcName(g_app.userDataDir);

    if (g_app.verifyDir.empty()) {
        std::wstring mtxName = L"Local\\TXL2MTX_" + g_app.ipcName;
        g_app.singleInstanceMutex = CreateMutexW(nullptr, FALSE, mtxName.c_str());
        bool alreadyRunning = (g_app.singleInstanceMutex && GetLastError() == ERROR_ALREADY_EXISTS);
        auto tryForward = [&]() -> bool {
            HWND existing = FindWindowExW(HWND_MESSAGE, nullptr, L"TeXlineV2IPC", g_app.ipcName.c_str());
            if (!existing) return false;
            DWORD pid = 0; GetWindowThreadProcessId(existing, &pid); if (pid) AllowSetForegroundWindow(pid);
            std::string u8 = wideToUtf8(g_app.initialFile);
            COPYDATASTRUCT cds{TXL_COPYDATA_OPEN, (DWORD)u8.size(), u8.empty() ? nullptr : (void*)u8.data()};
            DWORD_PTR res = 0;
            return SendMessageTimeoutW(existing, WM_COPYDATA, 0, (LPARAM)&cds, SMTO_ABORTIFHUNG, 2500, &res) && res;
        };
        if (tryForward()) { if (g_app.singleInstanceMutex) CloseHandle(g_app.singleInstanceMutex); return 0; }
        if (alreadyRunning) {
            for (int wait = 0; wait < 100; ++wait) {
                Sleep(15);
                if (tryForward()) { CloseHandle(g_app.singleInstanceMutex); return 0; }
            }
        }
    }

    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    g_app.settingsPath = (fs::path(g_app.userDataDir) / L"settings.json").wstring();
    g_app.bgBrush = CreateSolidBrush(RGB(255, 255, 255));

    struct AppTeardown {
        ~AppTeardown() {
            g_app.shuttingDown.store(true);
            g_localAgent.stop();
            if (g_app.toolsThread.joinable()) g_app.toolsThread.join();
            {
                std::unique_lock<std::mutex> lk(g_app.rpcDrainMu);
                g_app.rpcDrainCv.wait_for(lk, std::chrono::seconds(4), []() { return g_app.activeRpcWorkers.load() == 0; });
            }
            lspShutdown(); agentShutdownAll();
            if (g_app.bgBrush) { DeleteObject(g_app.bgBrush); g_app.bgBrush = nullptr; }
            if (g_app.hIconBig) { DestroyIcon(g_app.hIconBig); g_app.hIconBig = nullptr; }
            if (g_app.hIconSmall) { DestroyIcon(g_app.hIconSmall); g_app.hIconSmall = nullptr; }
            if (g_app.singleInstanceMutex) { CloseHandle(g_app.singleInstanceMutex); g_app.singleInstanceMutex = nullptr; }
            CoUninitialize();
        }
    } appTeardown;

    g_app.toolsThread = std::thread([]() {
        TexToolchain tc = discoverTexToolchain();
        Json flags;
        { std::lock_guard<std::mutex> lk(g_app.toolsMutex); if (g_app.texTools.binDir.empty()) g_app.texTools = std::move(tc); g_app.toolsReady = true; flags = texToolsFlagsJson(g_app.texTools); }
        g_app.toolsCv.notify_all();
        if (!g_app.shuttingDown.load() && g_app.editorWin.ready.load()) emitEvent(g_app.editorWin, "app.toolsReady", flags);
    });

    g_app.preloadFuture = std::async(std::launch::async, [sp = g_app.settingsPath, initF = g_app.initialFile]() {
        PreloadData d; std::string raw, err; Json parsed;
        if (readFileUtf8(sp, raw, err) && Json::parse(raw, parsed) && parsed.type == Json::Object) d.settings = std::move(parsed);
        if (!initF.empty() && buildFileReadJson(initF, d.initialDoc, err)) d.hasInitialDoc = true;
        return d;
    });

    if (g_app.verifyDir.empty()) {
        WNDCLASSEXW ipcWc{sizeof(ipcWc)}; ipcWc.lpfnWndProc = IpcWndProc; ipcWc.hInstance = hInstance; ipcWc.lpszClassName = L"TeXlineV2IPC";
        RegisterClassExW(&ipcWc);
        g_app.ipcHwnd = CreateWindowExW(0, L"TeXlineV2IPC", g_app.ipcName.c_str(), 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, hInstance, nullptr);
    }

    UINT sysDpi = GetDpiForSystem();
    g_app.hIconBig = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(101), IMAGE_ICON, GetSystemMetricsForDpi(SM_CXICON, sysDpi), GetSystemMetricsForDpi(SM_CYICON, sysDpi), LR_DEFAULTCOLOR));
    g_app.hIconSmall = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(101), IMAGE_ICON, GetSystemMetricsForDpi(SM_CXSMICON, sysDpi), GetSystemMetricsForDpi(SM_CYSMICON, sysDpi), LR_DEFAULTCOLOR));
    WNDCLASSEXW wc{sizeof(wc)}; wc.style = CS_HREDRAW | CS_VREDRAW; wc.lpfnWndProc = WndProc; wc.hInstance = hInstance;
    wc.hIcon = g_app.hIconBig; wc.hIconSm = g_app.hIconSmall;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW); wc.hbrBackground = g_app.bgBrush; wc.lpszClassName = L"TeXlineV2Window";
    RegisterClassExW(&wc);

    RECT wa{}; SystemParametersInfoW(SPI_GETWORKAREA, 0, &wa, 0); UINT dpi = sysDpi;
    int iw = std::min((int)(wa.right - wa.left) - 48, MulDiv(1020, dpi, 96)), ih = std::min((int)(wa.bottom - wa.top) - 48, MulDiv(760, dpi, 96));
    // enqueueJs reserves generation zero for events without an owner check.
    g_app.editorWin.generation.store(1);
    g_app.editorWin.hwnd = createNativeWindow(g_app.editorWin, L"TeXline", wa.left + 28, wa.top + ((int)(wa.bottom - wa.top) - ih) / 2, iw, ih, nCmdShow);
    if (!g_app.editorWin.hwnd) return 1;

    if(!startEditorWeb())return 1;

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0)) { TranslateMessage(&msg); DispatchMessageW(&msg); }
    return (int)msg.wParam;
}
