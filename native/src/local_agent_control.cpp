#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <windows.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <winhttp.h>
#include "local_agent_control.h"
#include "extra_ops.h"
#include "version_gen.h"
#include <algorithm>
#include <atomic>
#include <charconv>
#include <chrono>
#include <cstring>
#include <climits>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <mutex>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <unordered_set>

namespace texline {
namespace {
using namespace std;
namespace fs = std::filesystem;
constexpr size_t maxBody = 2 * 1024 * 1024;
constexpr char offline[] = "TeXline is not running or Local Agent Control is disabled. Open TeXline and enable Settings -> AI Linkage.";
constexpr char hexDigits[] = "0123456789abcdef";

Json object(initializer_list<pair<const string, Json>> fields) {
    auto j = Json::object();
    j.obj.insert(fields);
    return j;
}
Json failure(const string& error) { return object({{"ok",false},{"error",error}}); }
const Json& get(const Json& j, const char* key) {
    static const Json empty;
    auto p = j.get(key);
    return p ? *p : empty;
}
const string& str(const Json& j, const char* key) { return get(j,key).str; }
bool validUtf8(const string& bytes) {
    return bytes.empty() || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes.data(), int(bytes.size()), nullptr, 0);
}

// Json::Parser is recursive and accepts a prefix. Bound untrusted input first.
bool parse(const string& text, Json& value) {
    int depth = 0;
    bool quoted = false, escaped = false;
    for (unsigned char c : text) {
        if (quoted && c < 32) return false;
        if (escaped) {
            if (!strchr("\"\\/bfnrtu",c)) return false;
            escaped = false;
        } else if (quoted && c == '\\') escaped = true;
        else if (c == '"') quoted = !quoted;
        else if (!quoted && (c == '[' || c == '{') && ++depth > 64) return false;
        else if (!quoted && (c == ']' || c == '}') && --depth < 0) return false;
    }
    Json::Parser parser{text};
    if (depth || quoted || !parser.parseValue(value)) return false;
    parser.skipWs();
    return parser.pos == text.size() && validUtf8(value.dump());
}
bool decimal(string_view s, unsigned& n) {
    auto end = s.data()+s.size();
    auto r = from_chars(s.data(),end,n);
    return r.ec == errc{} && r.ptr == end;
}
string lower(string s) {
    for (auto& c : s) if (c >= 'A' && c <= 'Z') c += 'a'-'A';
    return s;
}
string_view trim(string_view s) {
    auto first = s.find_first_not_of(" \t");
    return first == s.npos ? s.substr(0,0) : s.substr(first,s.find_last_not_of(" \t")-first+1);
}
template<class T> void wipe(T& s) {
    SecureZeroMemory(s.data(), s.size()*sizeof(s[0]));
    s.clear();
}
wstring env(const wchar_t* key) {
    DWORD count = GetEnvironmentVariableW(key,nullptr,0);
    if (!count) return {};
    wstring s(count,0);
    auto n = GetEnvironmentVariableW(key,s.data(),count);
    if (n >= count) return {};
    s.resize(n);
    return s;
}
wstring executable() {
    wstring s(32768,0);
    s.resize(GetModuleFileNameW(nullptr,s.data(),DWORD(s.size())));
    return s;
}
wstring localPath(const wchar_t* suffix) {
    auto dir = env(L"LOCALAPPDATA");
    return dir.empty() ? dir : dir + L"\\TeXline\\" + suffix;
}
wstring discovery() {
    auto path = env(L"TEXLINE_LOCAL_AGENT_FILE");
    return path.empty() ? localPath(L"local-agent.json") : path;
}
wstring shim() { return localPath(L"bin\\texline.cmd"); }

bool writeBytes(HANDLE file, string_view bytes) {
    while (!bytes.empty()) {
        DWORD written = 0;
        if (!WriteFile(file,bytes.data(),DWORD(min<size_t>(bytes.size(),65536)),&written,nullptr) || !written) return false;
        bytes.remove_prefix(written);
    }
    return true;
}

// Install a protected DACL at creation, before even the first byte of a
// credential is visible. A rename on the same volume retains that DACL.
struct PrivateAcl {
    alignas(TOKEN_USER) BYTE user[sizeof(TOKEN_USER)+SECURITY_MAX_SID_SIZE]{};
    PACL acl = nullptr;
    SECURITY_DESCRIPTOR sd{};
    SECURITY_ATTRIBUTES sa{sizeof(sa),&sd,FALSE};
    ~PrivateAcl() { LocalFree(acl); }
    bool init() {
        HANDLE token;
        if (!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)) return false;
        DWORD size;
        BOOL ok = GetTokenInformation(token,TokenUser,user,sizeof(user),&size);
        CloseHandle(token);
        if (!ok) return false;
        EXPLICIT_ACCESSW entry{};
        entry.grfAccessPermissions = FILE_ALL_ACCESS;
        entry.grfAccessMode = SET_ACCESS;
        entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
        entry.Trustee.TrusteeType = TRUSTEE_IS_USER;
        entry.Trustee.ptstrName = static_cast<LPWSTR>(reinterpret_cast<TOKEN_USER*>(user)->User.Sid);
        return SetEntriesInAclW(1,&entry,nullptr,&acl) == ERROR_SUCCESS &&
               InitializeSecurityDescriptor(&sd,SECURITY_DESCRIPTOR_REVISION) &&
               SetSecurityDescriptorDacl(&sd,TRUE,acl,FALSE) &&
               SetSecurityDescriptorControl(&sd,SE_DACL_PROTECTED,SE_DACL_PROTECTED);
    }
};

bool save(const wstring& path, string_view bytes, bool protect = true, bool exclusive = false) {
    if (path.empty()) return false;
    error_code ec;
    auto dir = fs::path(path).parent_path();
    if (!dir.empty()) fs::create_directories(dir,ec);
    PrivateAcl security;
    if (ec || (protect && !security.init())) return false;
    static atomic<unsigned> sequence{};
    auto temp = path + L"." + to_wstring(GetCurrentProcessId()) + L"." + to_wstring(++sequence) + L".tmp";
    HANDLE file = CreateFileW(temp.c_str(),GENERIC_WRITE | (protect ? WRITE_DAC : 0),0,protect ? &security.sa : nullptr,
                              CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    bool ok = true;
    if (protect) {
        constexpr DWORD flags = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
        DWORD rc = SetNamedSecurityInfoW(temp.data(),SE_FILE_OBJECT,flags,nullptr,nullptr,security.acl,nullptr);
        // A restricted token may not re-open a SID-only file for WRITE_DAC.
        // Use the original creation handle with the exact same protected ACL.
        if (rc == ERROR_ACCESS_DENIED || rc == ERROR_SHARING_VIOLATION)
            rc = SetSecurityInfo(file,SE_FILE_OBJECT,flags,nullptr,nullptr,security.acl,nullptr);
        ok = rc == ERROR_SUCCESS;
    }
    ok = ok && writeBytes(file,bytes) && FlushFileBuffers(file);
    CloseHandle(file);
    if (ok && MoveFileExW(temp.c_str(),path.c_str(),(exclusive ? 0 : MOVEFILE_REPLACE_EXISTING) | MOVEFILE_WRITE_THROUGH)) return true;
    DeleteFileW(temp.c_str());
    return false;
}

wstring finalPathOfHandle(HANDLE h) {
    wstring out(32768,0);
    DWORD n = GetFinalPathNameByHandleW(h,out.data(),DWORD(out.size()),FILE_NAME_NORMALIZED);
    if (!n || n >= out.size()) return {};
    out.resize(n);
    if (out.starts_with(L"\\\\?\\UNC\\")) return L"\\\\" + out.substr(8);
    if (out.starts_with(L"\\\\?\\")) return out.substr(4);
    return out;
}

wstring finalPath(const fs::path& path) {
    HANDLE h = CreateFileW(path.c_str(),0,FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,nullptr,
                           OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    auto result = finalPathOfHandle(h);
    CloseHandle(h);
    return result;
}

bool validatedPaths(const string& workspace, const string& file, string& dir, string& targetFile) {
    if (workspace.empty()) return file.empty();
    if (file.find('\0') != string::npos || workspace.find('\0') != string::npos ||
        trim(file) != file || file.starts_with("\\\\") || file.starts_with("//")) return false;
    fs::path base(utf8ToWide(workspace)), path(utf8ToWide(file));
    error_code ec;
    if (!base.is_absolute() || !fs::is_directory(base,ec)) return false;
    auto root = finalPath(base);
    if (root.empty()) return false;
    dir = wideToUtf8(root);
    if (file.empty()) return true;
    if (path.empty() || path.root_name().native().size() > 2 ||
        (path.has_root_path() && !path.is_absolute())) return false;
    for (const auto& part : path.relative_path()) {
        const auto& name = part.native();
        if (name == L".") continue;
        if (name.empty() || name == L".." || name.back() == '.' || name.back() == ' ' || name.find(L':') != name.npos) return false;
    }
    if (root.back() != L'\\') root += L'\\';
    // Follow junctions/symlinks using opened handles. For a new leaf require
    // an existing, resolved parent. Never fall back through a dangling link.
    auto target = base / path;
    auto resolved = finalPath(target);
    if (resolved.empty()) {
        if (GetFileAttributesW(target.c_str()) != INVALID_FILE_ATTRIBUTES || GetLastError() != ERROR_FILE_NOT_FOUND) return false;
        auto parent = finalPath(target.parent_path());
        if (parent.empty()) return false;
        resolved = (fs::path(parent)/target.filename()).wstring();
    }
    targetFile = wideToUtf8(resolved);
    return resolved.size() > root.size() &&
           CompareStringOrdinal(root.data(),int(root.size()),resolved.data(),int(root.size()),TRUE) == CSTR_EQUAL;
}

bool extendedWait(const string& tool, const Json& args) {
    return tool == "compile" || (tool == "propose_edit" && get(args,"apply_and_diff").asBool());
}

string randomHex(size_t numBytes) {
    if (numBytes == 0 || numBytes > 32) numBytes = 8;
    BYTE buf[32]{};
    if (BCryptGenRandom(nullptr,buf,ULONG(numBytes),BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        static atomic<uint64_t> fallbackSeq{0};
        uint64_t v = (uint64_t(GetCurrentProcessId()) << 32) ^ GetTickCount64() ^ (++fallbackSeq);
        for (size_t i=0; i<numBytes; ++i) buf[i] = BYTE((v >> ((i%8)*8)) ^ (i*31));
    }
    string out;
    out.reserve(numBytes*2);
    for (size_t i=0; i<numBytes; ++i) { out += hexDigits[buf[i]>>4]; out += hexDigits[buf[i]&15]; }
    SecureZeroMemory(buf,sizeof(buf));
    return out;
}

string sanitizeLabel(const string& raw, size_t maxBytes = 40) {
    if (raw.empty() || !validUtf8(raw)) return {};
    string cleaned;
    cleaned.reserve(min(raw.size(),maxBytes));
    bool prevSpace = true;
    for (size_t i=0; i<raw.size(); ) {
        unsigned char c = static_cast<unsigned char>(raw[i]);
        if (c < 0x20 || c == 0x7f) { ++i; continue; }
        if (c == ' ' || c == '\t') {
            if (!prevSpace && cleaned.size() < maxBytes) { cleaned.push_back(' '); prevSpace = true; }
            ++i;
            continue;
        }
        size_t len = 1;
        if ((c & 0xE0) == 0xC0) len = 2;
        else if ((c & 0xF0) == 0xE0) len = 3;
        else if ((c & 0xF8) == 0xF0) len = 4;
        if (i + len > raw.size() || cleaned.size() + len > maxBytes) break;
        cleaned.append(raw,i,len);
        prevSpace = false;
        i += len;
    }
    while (!cleaned.empty() && cleaned.back() == ' ') cleaned.pop_back();
    return cleaned;
}

string canonicalClientName(const string& raw) {
    auto clean = sanitizeLabel(raw,40);
    if (clean.empty()) return "MCP";
    auto low = lower(clean);
    if (low.find("antigravity") != string::npos || low == "agy") return "Antigravity";
    if (low.find("codex") != string::npos) return "Codex";
    if (low.find("claude") != string::npos) return "Claude";
    if (low.find("cursor") != string::npos) return "Cursor";
    if (low == "cli" || low == "texline-cli") return "CLI";
    if (low == "texline") return "TeXline";
    return clean;
}

Json buildClientMeta(const string& name, const string& version, const string& sessionId, const string& transport) {
    Json c = object({{"name",canonicalClientName(name)},{"transport",transport == "cli" ? "cli" : "mcp"}});
    auto ver = sanitizeLabel(version,32);
    if (!ver.empty()) c["version"] = ver;
    auto sid = sanitizeLabel(sessionId,32);
    if (!sid.empty()) c["sessionId"] = sid;
    return c;
}

Json sanitizeIncomingClient(const Json& raw) {
    if (raw.type != Json::Object) return buildClientMeta("MCP","","","mcp");
    return buildClientMeta(str(raw,"name"),str(raw,"version"),str(raw,"sessionId"),str(raw,"transport"));
}

const char* toolPhase(const string& tool) {
    if (tool == "get_workspace_state" || tool == "get_structure" || tool == "get_paper_map" || tool == "run_preflight") return "perceiving";
    if (tool == "navigate") return "navigating";
    if (tool == "propose_edit" || tool == "revert_agent_turn") return "editing";
    if (tool == "compile") return "compiling";
    if (tool == "inspect_pdf_region" || tool == "render_pdf_page") return "inspecting_pdf";
    if (tool == "trace_impact") return "verifying";
    return "linked";
}

const Json& tools() {
    static const Json list = [] {
        Json j;
        Json::parse(R"tools([
{"name":"get_workspace_state","description":"Read the open workspace, active file, selection, viewport, PDF state, diagnostics summary and build state.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
{"name":"get_structure","description":"Read the current document outline.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
{"name":"compile","description":"Compile the open TeX project.","inputSchema":{"type":"object","properties":{"engine":{"type":"string","enum":["auto","pdflatex","xelatex","lualatex","latexmk"]}},"additionalProperties":false}},
{"name":"run_preflight","description":"Check the project for typesetting and reference issues.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
{"name":"inspect_pdf_region","description":"Render a PNG around a source line using SyncTeX.","inputSchema":{"type":"object","properties":{"file":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":500000},"dpi":{"type":"integer","minimum":72,"maximum":288,"default":168},"context_px":{"type":"integer","minimum":60,"maximum":900,"default":220},"reveal_pdf":{"type":"boolean","default":false}},"required":["line"],"additionalProperties":false}},
{"name":"render_pdf_page","description":"Render one PDF page as a PNG.","inputSchema":{"type":"object","properties":{"page":{"type":"integer","minimum":1},"dpi":{"type":"integer","minimum":72,"maximum":240,"default":144},"reveal_pdf":{"type":"boolean","default":false}},"required":["page"],"additionalProperties":false}},
{"name":"propose_edit","description":"Queue exact source replacements for Track Changes review. Use document_version from the active workspace. A line_hint must match exactly. Auto-write requires explicit authorization.","inputSchema":{"type":"object","properties":{"document_version":{"type":"string","minLength":1,"maxLength":128},"file":{"type":"string"},"summary":{"type":"string"},"apply_and_diff":{"type":"boolean","default":false},"turn_id":{"type":"string"},"presentation":{"type":"string","enum":["auto","quiet"],"default":"auto"},"hunks":{"type":"array","minItems":1,"items":{"type":"object","properties":{"old_text":{"type":"string","minLength":1},"new_text":{"type":"string"},"line_hint":{"type":"integer","minimum":1},"note":{"type":"string"}},"required":["old_text","new_text"],"additionalProperties":false}}},"required":["hunks"],"additionalProperties":false}},
{"name":"navigate","description":"Jump to a source line and optionally synchronize the PDF.","inputSchema":{"type":"object","properties":{"document_version":{"type":"string","minLength":1,"maxLength":128},"file":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":500000},"sync_pdf":{"type":"boolean","default":true},"focus_pdf":{"type":"boolean","default":false}},"required":["line"],"additionalProperties":false}},
{"name":"trace_impact","description":"Inspect layout impact, diagnostics, aux label deltas and SyncTeX anchors for target lines.","inputSchema":{"type":"object","properties":{"file":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":500000},"lines":{"type":"array","maxItems":32,"items":{"type":"integer","minimum":1,"maximum":500000}},"include_diagnostics":{"type":"boolean","default":true},"include_aux":{"type":"boolean","default":true},"signal_source_if_defect":{"type":"boolean","default":true}},"additionalProperties":false}},
{"name":"revert_agent_turn","description":"Revert a previous agent turn by rejecting pending review hunks or restoring a clean auto-applied file.","inputSchema":{"type":"object","properties":{"turn_id":{"type":"string"}},"additionalProperties":false}},
{"name":"get_paper_map","description":"Read the active project's Paper Map. Outline, objects and references list nodes. Structure shows containment. Links are explicit uses from source to target. Citations is a bibliography subset. Unresolved lists missing or ambiguous targets. No AI inference. Filter by exact key or incident node ID. Pass snapshot_id on subsequent pages and node queries. Restart after a change. Check coverage before inferring absence.","inputSchema":{"type":"object","properties":{"scope":{"type":"string","enum":["project","compile"],"default":"project"},"snapshot_id":{"type":"string","minLength":1,"maxLength":128},"view":{"type":"string","enum":["outline","objects","references","structure","links","citations","unresolved"],"default":"outline"},"key":{"type":"string","minLength":1,"maxLength":512},"node_id":{"type":"string","minLength":1,"maxLength":256},"offset":{"type":"integer","minimum":0,"default":0},"limit":{"type":"integer","minimum":1,"maximum":100,"default":25}},"additionalProperties":false}}
])tools",j);
        return j;
    }();
    return list;
}
const Json* findTool(const string& tool) {
    for (auto& item : tools().arr) if (tool == str(item,"name")) return &item;
    return nullptr;
}
const Json* toolSchema(const string& tool) {
    auto item = findTool(tool);
    return item ? &get(*item,"inputSchema") : nullptr;
}
bool validEngine(const Json& schema, const string& name) {
    const auto& engines = get(get(get(schema,"properties"),"engine"),"enum").arr;
    return any_of(engines.begin(),engines.end(),[&](const Json& v){ return v.str == name; });
}

struct Response {
    int code;
    Json body;
    Response(int c, const char* error) : code(c), body(failure(error)) {}
    Response(int c, Json data) : code(c), body(std::move(data)) {}
};

bool authenticate(string_view value, const string& token) {
    if (value.size() != 71 || !value.starts_with("Bearer ") || token.size() != 64) return false;
    volatile unsigned diff = 0;
    for (size_t i=0; i<64; ++i) diff = diff | unsigned(value[i+7]^token[i]);
    return diff == 0;
}

struct Request {
    bool health = false;
    bool cancel = false;
    unsigned length = 0;

    int headers(string_view raw, unsigned port, const string& token) {
        if (raw.starts_with("OPTIONS ")) return 403;
        auto end = raw.find("\r\n");
        auto first = raw.substr(0,end);
        if (end == raw.npos) return 403;
        raw.remove_prefix(end+2);
        bool host = false, auth = false, hasLength = false;
        auto suffix = ":" + to_string(port);
        while (!raw.empty()) {
            end = raw.find("\r\n");
            if (end == raw.npos) return 400;
            auto line = raw.substr(0,end);
            raw.remove_prefix(end+2);
            auto colon = line.find(':');
            if (!colon || colon == line.npos) return 400;
            auto name = lower(string(line.substr(0,colon)));
            if (name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != name.npos) return 400;
            auto value = trim(line.substr(colon+1));
            if (name == "origin" || name == "referer" || name == "sec-fetch-site") return 403;
            if (name == "host") {
                if (host || (value != "127.0.0.1"+suffix && lower(string(value)) != "localhost"+suffix)) return 403;
                host = true;
            } else if (name == "authorization") {
                if (auth) return 401;
                auth = true;
                if (!authenticate(value,token)) authFailed = true;
            } else if (name == "content-length") {
                if (hasLength || !decimal(value,length)) return 400;
                hasLength = true;
            } else if (name == "transfer-encoding") return 400;
        }
        if (!host) return 403;
        if (!auth || authFailed) return 401;
        if (length > maxBody) return 413;
        health = first == "GET /health HTTP/1.1" || first == "GET /health HTTP/1.0";
        cancel = first == "POST /cancel HTTP/1.1" || first == "POST /cancel HTTP/1.0";
        bool rpc = first == "POST /rpc HTTP/1.1" || first == "POST /rpc HTTP/1.0";
        if (!health && !cancel && !rpc) return 404;
        return health ? (length ? 400 : 200) : (hasLength ? 200 : 400);
    }
    bool authFailed = false;
};
const char* reason(int code) {
    switch (code) {
        case 200: return "OK";
        case 400: return "Bad Request";
        case 401: return "Unauthorized";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 408: return "Request Timeout";
        case 409: return "Conflict";
        case 413: return "Payload Too Large";
        case 503: return "Service Unavailable";
        case 504: return "Gateway Timeout";
        default: return "Error";
    }
}
void respond(SOCKET socket, const Response& r) {
    auto body = r.body.dump();
    auto head = "HTTP/1.1 " + to_string(r.code) + " " + reason(r.code) +
                "\r\nContent-Type: application/json; charset=utf-8\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: " +
                to_string(body.size()) + "\r\n\r\n";
    ULONGLONG deadline = GetTickCount64()+65000;
    for (auto part : {string_view(head),string_view(body)}) {
        while (!part.empty()) {
            auto now = GetTickCount64();
            if (now >= deadline) return;
            DWORD ms = DWORD(deadline-now);
            if (setsockopt(socket,SOL_SOCKET,SO_SNDTIMEO,reinterpret_cast<char*>(&ms),sizeof(ms))) return;
            int n = send(socket,part.data(),int(min<size_t>(65536,part.size())),0);
            if (n <= 0) return;
            part.remove_prefix(n);
        }
    }
    shutdown(socket,SD_SEND);
    DWORD drainMs = 150;
    setsockopt(socket,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<char*>(&drainMs),sizeof(drainMs));
    char discard[1024];
    for (int drained = 0; drained < 65536;) {
        int n = recv(socket,discard,sizeof(discard),0);
        if (n <= 0) break;
        drained += n;
    }
}
} // namespace

// The editor owns start/stop. Each accepted connection owns one slot until
// its worker exits. Primary slots handle up to 12 concurrent RPCs; two
// dedicated control slots accept /health and /cancel even if all primary
// connections are busy or slow, so cancellation can never be starved.
struct LocalAgentControl::State {
    struct Slot {
        SOCKET socket = INVALID_SOCKET;
        thread worker;
        mutex mu;
        condition_variable wake;
        string id;
        string operationId;
        string tool;
        string cancelCode;
        string cancelError;
        Json client;
        Json answer;
        uint64_t epoch = 0;
        int httpCode = 0;
        bool silent = false;
        bool done = false;
        bool cancelled = false;
        bool activityEmitted = false;
    } slots[14], controlSlots[2];
    static constexpr size_t maxEarlyCancels = 128;
    mutex control;
    Emit emit;
    Emit emitActivity;
    bool enabled = false, allow = false, paused = false, stopping = false, winsock = false;
    string workspace, active, error, token;
    uint64_t workspaceGen = 0;
    uint64_t controlEpoch = 0;
    ULONGLONG yieldCooldownUntil = 0;
    int activeRpcCount = 0;
    deque<string> earlyCancelOrder;
    unordered_set<string> earlyCancelledOps;
    unsigned port = 0;
    uint64_t next = 0;
    SOCKET listener = INVALID_SOCKET;
    thread acceptor;
    wstring published;

    State(Emit requestSink, Emit activitySink) : emit(requestSink), emitActivity(activitySink) {}
    void broadcast(const Json& ev) const {
        if (emitActivity) emitActivity(ev);
    }
    void recordEarlyCancelLocked(const string& opId) {
        if (opId.empty() || earlyCancelledOps.count(opId)) return;
        if (earlyCancelOrder.size() >= maxEarlyCancels) {
            earlyCancelledOps.erase(earlyCancelOrder.front());
            earlyCancelOrder.pop_front();
        }
        earlyCancelOrder.push_back(opId);
        earlyCancelledOps.insert(opId);
    }
    bool consumeEarlyCancelLocked(const string& opId) {
        if (opId.empty()) return false;
        auto it = earlyCancelledOps.find(opId);
        if (it == earlyCancelledOps.end()) return false;
        earlyCancelledOps.erase(it);
        auto qit = find(earlyCancelOrder.begin(),earlyCancelOrder.end(),opId);
        if (qit != earlyCancelOrder.end()) earlyCancelOrder.erase(qit);
        return true;
    }
    Response handle(Slot& slot, bool controlOnly = false) {
        string data;
        data.reserve(controlOnly ? 4096 : 20480);
        auto deadline = GetTickCount64() + (controlOnly ? 2000 : 10000);
        auto read = [&](size_t limit) {
            auto now = GetTickCount64();
            if (now >= deadline) return false;
            DWORD timeout = DWORD(deadline-now);
            if (setsockopt(slot.socket,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<char*>(&timeout),sizeof(timeout))) return false;
            char buf[4096];
            int n = recv(slot.socket,buf,int(min(limit,sizeof(buf))),0);
            if (n <= 0) return false;
            data.append(buf,n);
            SecureZeroMemory(buf,n);
            return true;
        };
        size_t end;
        while ((end=data.find("\r\n\r\n")) == string::npos) {
            if (data.size() >= 16384) return {400,"Invalid headers"};
            if (!read(4096)) return {408,"Read timeout"};
        }
        if (end > 16384) return {400,"Invalid headers"};
        Request req;
        int status = req.headers(string_view(data).substr(0,end+2),port,token);
        SecureZeroMemory(data.data(),end+4);
        if (status != 200) return {status,reason(status)};
        if (req.health) {
            lock_guard lock(control);
            return {200,object({{"ok",true},{"pid",int64_t(GetCurrentProcessId())},{"port",int(port)},
                                {"allowAutoWrite",allow},{"paused",paused},{"controlEpoch",double(controlEpoch)},
                                {"workspaceDir",workspace},{"activeFile",active}})};
        }
        if (controlOnly && !req.cancel) return {503,"Too many concurrent requests"};
        data.erase(0,end+4);
        if (data.size() > req.length) return {400,"Invalid length"};
        while (data.size() < req.length) if (!read(req.length-data.size())) return {408,"Read timeout"};
        Json request;
        if (!parse(data,request) || request.type != Json::Object) return {400,"Invalid JSON"};
        if (req.cancel) {
            auto opId = sanitizeLabel(str(request,"operationId"),64);
            if (opId.empty()) return {400,"Missing operationId"};
            bool cancelledAny = false;
            {
                lock_guard lock(control);
                for (auto& candidate : slots) {
                    lock_guard pending(candidate.mu);
                    if (candidate.done || candidate.operationId != opId) continue;
                    candidate.cancelled = true;
                    candidate.activityEmitted = false;
                    candidate.cancelCode = "CLIENT_CANCELLED";
                    candidate.cancelError = "Cancelled by MCP client";
                    candidate.httpCode = 409;
                    candidate.done = true;
                    candidate.wake.notify_one();
                    cancelledAny = true;
                }
                if (!cancelledAny) recordEarlyCancelLocked(opId);
            }
            return {200,object({{"ok",true},{"cancelled",cancelledAny}})};
        }
        const auto tool = str(request,"tool");
        auto schema = toolSchema(tool);
        if (!schema) return {400,"Unknown tool"};
        if (!request.get("args")) request["args"] = Json::object();
        const auto& args = get(request,"args");
        if (args.type != Json::Object) return {400,"Invalid arguments"};
        if (tool == "get_paper_map") {
            const auto& properties = get(*schema,"properties");
            for (const auto& arg : args.obj) if (!properties.get(arg.first)) return {400,"Invalid get_paper_map arguments"};
        }
        if (tool == "compile" && args.get("engine") && !validEngine(*schema,str(args,"engine")))
            return {400,"Invalid engine"};
        if (tool == "propose_edit") {
            if (auto pres = args.get("presentation"); pres && (pres->type != Json::String || (pres->str != "auto" && pres->str != "quiet")))
                return {400,"Invalid presentation"};
            if (auto tid = args.get("turn_id"); tid && (tid->type != Json::String || tid->str.size() > 128))
                return {400,"Invalid turn_id"};
        }
        if (tool == "revert_agent_turn") {
            if (auto tid = args.get("turn_id"); tid && (tid->type != Json::String || tid->str.size() > 128))
                return {400,"Invalid turn_id"};
        }
        if (tool == "navigate") {
            if (auto fp = args.get("focus_pdf"); fp && fp->type != Json::Bool) return {400,"Invalid focus_pdf"};
            if (auto sp = args.get("sync_pdf"); sp && sp->type != Json::Bool) return {400,"Invalid sync_pdf"};
        }
        if (tool == "inspect_pdf_region" || tool == "render_pdf_page") {
            if (auto rv = args.get("reveal_pdf"); rv && rv->type != Json::Bool) return {400,"Invalid reveal_pdf"};
        }
        if (tool == "trace_impact") {
            if (auto ls = args.get("lines")) {
                if (ls->type != Json::Array || ls->arr.size() > 32) return {400,"Invalid lines"};
                for (const auto& item : ls->arr) {
                    if (item.type != Json::Number || floor(item.num) != item.num || item.num < 1 || item.num > 500000)
                        return {400,"Invalid lines"};
                }
            }
            for (const char* bf : {"include_diagnostics","include_aux","signal_source_if_defect"}) {
                if (auto fv = args.get(bf); fv && fv->type != Json::Bool) return {400,"Invalid boolean option"};
            }
        }

        const auto& meta = get(request,"meta");
        const auto clientObj = sanitizeIncomingClient(get(meta,"client"));
        string opId = sanitizeLabel(str(meta,"operationId"),64);
        if (opId.empty()) opId = "op-" + randomHex(8);
        const bool silent = get(meta,"silent").asBool(false);
        const bool bypassPause = silent && tool == "get_workspace_state";

        unique_lock lock(control);
        if (!enabled || stopping) return {503,"Stopped"};
        if (consumeEarlyCancelLocked(opId))
            return {409,object({{"ok",false},{"code","CLIENT_CANCELLED"},{"error","Cancelled by MCP client"}})};
        if (!bypassPause && paused)
            return {409,object({{"ok",false},{"code","PAUSED_BY_USER"},{"error","Local agent control is paused by user"}})};
        if (!bypassPause && yieldCooldownUntil && GetTickCount64() < yieldCooldownUntil)
            return {409,object({{"ok",false},{"code","USER_YIELDED"},{"error","Interrupted by user in TeXline"}})};
        if (activeRpcCount >= 12) return {503,"Too many concurrent requests"};
        if (auto file = args.get("file"); file && file->type != Json::String)
            return {403,"Path outside open workspace"};
        const auto generation = workspaceGen;
        const auto root = workspace;
        string dir, target;
        lock.unlock();
        if (!validatedPaths(root,str(args,"file"),dir,target)) return {403,"Path outside open workspace"};
        lock.lock();
        if (!enabled || stopping || generation != workspaceGen) return {403,"Workspace changed"};
        if (consumeEarlyCancelLocked(opId))
            return {409,object({{"ok",false},{"code","CLIENT_CANCELLED"},{"error","Cancelled by MCP client"}})};
        if (!bypassPause && paused)
            return {409,object({{"ok",false},{"code","PAUSED_BY_USER"},{"error","Local agent control is paused by user"}})};
        if (!bypassPause && yieldCooldownUntil && GetTickCount64() < yieldCooldownUntil)
            return {409,object({{"ok",false},{"code","USER_YIELDED"},{"error","Interrupted by user in TeXline"}})};
        if (activeRpcCount >= 12) return {503,"Too many concurrent requests"};
        if (tool == "propose_edit") {
            auto apply = args.get("apply_and_diff");
            if (apply && apply->type != Json::Bool) return {400,"Invalid apply_and_diff"};
            if (apply && apply->b && !allow) return {403,"Auto-write is disabled in TeXline settings"};
        }
        ++activeRpcCount;
        struct RpcSlotGuard {
            State* st;
            unique_lock<mutex>* outerLock;
            ~RpcSlotGuard() {
                if (outerLock && outerLock->owns_lock()) {
                    if (st->activeRpcCount > 0) --st->activeRpcCount;
                } else {
                    lock_guard g(st->control);
                    if (st->activeRpcCount > 0) --st->activeRpcCount;
                }
            }
        } rpcGuard{this,&lock};

        const uint64_t epoch = controlEpoch;
        const string activeCopy = active;
        unique_lock pending(slot.mu);
        slot.id = to_string(++next);
        slot.operationId = opId;
        slot.tool = tool;
        slot.client = clientObj;
        slot.epoch = epoch;
        slot.silent = silent;
        slot.done = false;
        slot.cancelled = false;
        slot.activityEmitted = false;
        slot.cancelCode.clear();
        slot.cancelError.clear();
        slot.httpCode = 0;
        slot.answer = Json();
        const string reqIdCopy = slot.id;

        Json reqPayload = object({{"reqId",reqIdCopy},{"operationId",opId},{"controlEpoch",double(epoch)},
                                  {"tool",tool},{"args",args},{"client",clientObj},
                                  {"workspaceDir",dir},{"targetFile",target},{"workspaceGen",double(generation)},
                                  {"silent",silent}});
        Json startAct;
        if (!silent) {
            startAct = object({{"reqId",reqIdCopy},{"operationId",opId},{"controlEpoch",double(epoch)},
                               {"stage","start"},{"phase",toolPhase(tool)},{"tool",tool},
                               {"client",clientObj},{"silent",false}});
            if (!target.empty()) startAct["file"] = target;
            else if (!activeCopy.empty()) startAct["file"] = activeCopy;
            if (auto ln = args.get("line"); ln && ln->type == Json::Number) startAct["line"] = ln->asInt(0);
            if (auto sm = args.get("summary"); sm && sm->type == Json::String && !sm->str.empty()) startAct["summary"] = sm->str;
            if (auto hk = args.get("hunks"); hk && hk->type == Json::Array) startAct["hunkCount"] = int(hk->arr.size());
            if (tool == "render_pdf_page") {
                if (auto pg = args.get("page"); pg && pg->type == Json::Number) {
                    startAct["pdf"] = object({{"action","inspect"},{"page",pg->asInt(1)},
                                              {"scroll",get(args,"reveal_pdf").asBool(false)}});
                }
            }
        }
        emit(reqPayload);
        lock.unlock();
        if (!silent) broadcast(startAct);

        bool ready = slot.wake.wait_for(pending,chrono::seconds(extendedWait(tool,args) ? 90 : 20),[&]{return slot.done;});
        slot.id.clear();
        slot.operationId.clear();
        if (!ready) {
            pending.unlock();
            Json cancelAct = object({{"reqId",reqIdCopy},{"operationId",opId},{"controlEpoch",double(epoch)},
                                     {"stage","cancelled"},{"phase","idle"},{"tool",tool},{"client",clientObj},
                                     {"silent",silent},{"timedOut",true},{"error","Editor timed out"}});
            if (!silent) cancelAct["pdf"] = object({{"action","clear"},{"page",0}});
            broadcast(cancelAct);
            return {504,"Editor timed out"};
        }
        if (slot.cancelled) {
            string cCode = slot.cancelCode.empty() ? "USER_YIELDED" : slot.cancelCode;
            string cErr = slot.cancelError.empty() ? "Interrupted by user in TeXline" : slot.cancelError;
            int http = slot.httpCode ? slot.httpCode : 409;
            bool alreadyBroadcast = slot.activityEmitted;
            pending.unlock();
            if (!silent && !alreadyBroadcast) {
                broadcast(object({{"reqId",reqIdCopy},{"operationId",opId},{"controlEpoch",double(epoch)},
                                  {"stage","cancelled"},{"phase","idle"},{"tool",tool},{"client",clientObj},
                                  {"silent",false},{"error",cErr},
                                  {"pdf",object({{"action","clear"},{"page",0}})}}));
            }
            return {http,object({{"ok",false},{"code",cCode},{"error",cErr}})};
        }
        auto reply = std::move(slot.answer);
        pending.unlock();
        bool ok = get(reply,"ok").asBool();
        auto code = get(reply,"code").asNumber();
        int http = ok ? 200 : (code >= 400 && code <= 599 ? int(code) : 500);
        if (!silent) {
            Json endAct = object({{"reqId",reqIdCopy},{"operationId",opId},{"controlEpoch",double(epoch)},
                                  {"stage",ok ? "end" : "error"},{"phase","idle"},{"tool",tool},
                                  {"client",clientObj},{"silent",false}});
            if (!target.empty()) endAct["file"] = target;
            else if (!activeCopy.empty()) endAct["file"] = activeCopy;
            if (!ok && !str(reply,"error").empty()) endAct["error"] = str(reply,"error");
            if (auto tel = reply.get("telemetry"); tel && tel->type == Json::Object) {
                for (const auto& kv : tel->obj) {
                    if (kv.first == "reqId" || kv.first == "operationId" || kv.first == "controlEpoch" || kv.first == "client") continue;
                    endAct[kv.first] = kv.second;
                }
            }
            broadcast(endAct);
        }
        Json respBody = object({{"ok",ok},{"result",get(reply,"result")},{"error",str(reply,"error")}});
        if (auto ec = reply.get("errorCode"); ec && ec->type == Json::String && !ec->str.empty()) respBody["code"] = ec->str;
        return {http,std::move(respBody)};
    }

    void acceptLoop(SOCKET server) {
        for (;;) {
            SOCKET s = accept(server,nullptr,nullptr);
            if (s == INVALID_SOCKET) {
                if (WSAGetLastError() == WSAECONNRESET) continue;
                return;
            }
            lock_guard lock(control);
            if (stopping) { closesocket(s); continue; }
            bool controlOnly = false;
            Slot* chosen = nullptr;
            for (auto& p : slots) if (p.socket == INVALID_SOCKET) { chosen = &p; break; }
            if (!chosen) {
                for (auto& p : controlSlots) if (p.socket == INVALID_SOCKET) { chosen = &p; controlOnly = true; break; }
            }
            if (!chosen) { closesocket(s); continue; }
            if (chosen->worker.joinable()) chosen->worker.join();
            chosen->socket = s;
            SetHandleInformation(reinterpret_cast<HANDLE>(s),HANDLE_FLAG_INHERIT,0);
            try {
                chosen->worker = thread([this,chosen,controlOnly] {
                    try { respond(chosen->socket,handle(*chosen,controlOnly)); } catch (...) {}
                    lock_guard guard(control);
                    closesocket(chosen->socket);
                    chosen->socket = INVALID_SOCKET;
                });
            } catch (...) { closesocket(s); chosen->socket = INVALID_SOCKET; }
        }
    }

    bool start() {
        WSADATA data{};
        if (WSAStartup(MAKEWORD(2,2),&data)) return false;
        winsock = true;
        stopping = false;
        paused = false;
        yieldCooldownUntil = 0;
        earlyCancelOrder.clear();
        earlyCancelledOps.clear();
        listener = socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
        BOOL yes = TRUE;
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port = htons(0);
        int size = sizeof(addr);
        if (listener == INVALID_SOCKET ||
            !SetHandleInformation(reinterpret_cast<HANDLE>(listener),HANDLE_FLAG_INHERIT,0) ||
            setsockopt(listener,SOL_SOCKET,SO_EXCLUSIVEADDRUSE,reinterpret_cast<char*>(&yes),sizeof(yes)) ||
            ::bind(listener,reinterpret_cast<sockaddr*>(&addr),size) ||
            getsockname(listener,reinterpret_cast<sockaddr*>(&addr),&size) || listen(listener,16)) return false;
        port = ntohs(addr.sin_port);
        BYTE bytes[32]{};
        if (BCryptGenRandom(nullptr,bytes,sizeof(bytes),BCRYPT_USE_SYSTEM_PREFERRED_RNG)) return false;
        token.reserve(64);
        for (auto b : bytes) { token += hexDigits[b>>4]; token += hexDigits[b&15]; }
        SecureZeroMemory(bytes,sizeof(bytes));
        auto ms = chrono::duration_cast<chrono::milliseconds>(chrono::system_clock::now().time_since_epoch()).count();
        auto info = object({{"version",1},{"pid",int64_t(GetCurrentProcessId())},{"port",int(port)},
                            {"exePath",wideToUtf8(executable())},{"startedAt",int64_t(ms)}});
        auto raw = info.dump();
        raw.pop_back();
        raw += ",\"token\":\"";
        raw.reserve(raw.size()+66);
        raw.append(token).append("\"}");
        auto path = discovery();
        bool ok = save(path,raw);
        wipe(raw);
        if (!ok) return false;
        published = std::move(path);
        acceptor = thread(&State::acceptLoop,this,listener);
        return true;
    }
};

LocalAgentControl::LocalAgentControl(Emit requestSink, Emit activitySink)
    : state(make_unique<State>(requestSink,activitySink)) {}
LocalAgentControl::~LocalAgentControl() { stop(); }
void LocalAgentControl::stop() {
    auto& s = *state;
    if (!s.winsock) return;
    {
        lock_guard lock(s.control);
        s.stopping = true;
        s.paused = false;
        s.yieldCooldownUntil = 0;
        s.earlyCancelOrder.clear();
        s.earlyCancelledOps.clear();
        if (s.listener != INVALID_SOCKET) closesocket(s.listener);
        s.listener = INVALID_SOCKET;
        for (auto& slot : s.slots) {
            if (slot.socket != INVALID_SOCKET) shutdown(slot.socket,SD_BOTH);
            lock_guard pending(slot.mu);
            slot.cancelled = true;
            slot.activityEmitted = true;
            slot.cancelCode = "STOPPED";
            slot.cancelError = "Stopped";
            slot.httpCode = 503;
            slot.done = true;
            slot.wake.notify_one();
        }
        for (auto& slot : s.controlSlots) {
            if (slot.socket != INVALID_SOCKET) shutdown(slot.socket,SD_BOTH);
        }
    }
    if (s.acceptor.joinable()) s.acceptor.join();
    for (auto& slot : s.slots) if (slot.worker.joinable()) slot.worker.join();
    for (auto& slot : s.controlSlots) if (slot.worker.joinable()) slot.worker.join();
    if (!s.published.empty()) {
        string bytes;
        if (readFileBytesFastW(s.published,bytes,65536,true) && bytes.find(s.token) != string::npos)
            DeleteFileW(s.published.c_str());
        wipe(bytes);
        s.published.clear();
    }
    wipe(s.token);
    s.port = 0;
    WSACleanup();
    s.winsock = false;
}
Json LocalAgentControl::setEnabled(const Json& p) {
    auto& s = *state;
    bool wasPaused = false;
    {
        lock_guard lock(s.control);
        wasPaused = s.paused;
        s.enabled = get(p,"enabled").asBool(s.enabled);
        s.allow = get(p,"allowAutoWrite").asBool(s.allow);
    }
    s.error.clear();
    bool notifyResumed = false;
    uint64_t resumedEpoch = 0;
    if (!s.enabled) {
        stop();
        if (wasPaused) {
            lock_guard lock(s.control);
            resumedEpoch = ++s.controlEpoch;
            notifyResumed = true;
        }
    } else if (!s.port) {
        bool ok = false;
        try { ok = s.start(); } catch (...) {}
        if (!ok) {
            stop();
            s.error = "Cannot start the local control server or secure its discovery file";
        } else {
            lock_guard lock(s.control);
            resumedEpoch = ++s.controlEpoch;
            notifyResumed = true;
        }
    }
    if (notifyResumed) {
        s.broadcast(object({{"controlEpoch",double(resumedEpoch)},{"stage","resumed"},{"phase","idle"}}));
    }
    return status();
}
Json LocalAgentControl::setWorkspace(const Json& p) {
    lock_guard lock(state->control);
    const auto ws = p.get("workspaceDir") ? str(p,"workspaceDir") : str(p,"workspaceRoot");
    if (state->workspace != ws || state->active != str(p,"activeFile")) ++state->workspaceGen;
    state->workspace = ws;
    state->active = str(p,"activeFile");
    return object({{"ok",true},{"workspaceGen",double(state->workspaceGen)}});
}
HANDLE LocalAgentControl::openPaperSource(const Json& p) {
    const auto& file = str(p,"path");
    const auto& approved = str(p,"approvedWorkspaceDir");
    if (file.empty() || approved.empty()) return INVALID_HANDLE_VALUE;
    fs::path path(utf8ToWide(file));
    const auto ext = path.extension().wstring();
    if (!path.is_absolute() || (_wcsicmp(ext.c_str(),L".tex") && _wcsicmp(ext.c_str(),L".ltx") &&
        _wcsicmp(ext.c_str(),L".bib"))) return INVALID_HANDLE_VALUE;
    string workspace;
    uint64_t gen;
    {
        lock_guard lock(state->control);
        if (!state->enabled || state->paused || state->stopping) return INVALID_HANDLE_VALUE;
        workspace = state->workspace;
        gen = state->workspaceGen;
    }
    auto prefix = utf8ToWide(approved);
    if (prefix.empty()) return INVALID_HANDLE_VALUE;
    if (prefix.back() != L'\\') prefix += L'\\';
    path.make_preferred();
    if (path.native().size() <= prefix.size() ||
        CompareStringOrdinal(path.c_str(),int(prefix.size()),prefix.data(),int(prefix.size()),TRUE) != CSTR_EQUAL)
        return INVALID_HANDLE_VALUE;
    string dir, target;
    if (!validatedPaths(workspace,file,dir,target) || dir != approved || !utf8ToWide(target).starts_with(prefix) ||
        CompareStringOrdinal(path.c_str(),-1,utf8ToWide(target).c_str(),-1,TRUE) != CSTR_EQUAL)
        return INVALID_HANDLE_VALUE;
    HANDLE h = CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN,nullptr);
    if (h == INVALID_HANDLE_VALUE) return h;
    // Verify the opened file, including directory junction races and hard links.
    BY_HANDLE_FILE_INFORMATION info{};
    if (GetFileInformationByHandle(h,&info) && info.nNumberOfLinks == 1 &&
        !(info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) &&
        finalPathOfHandle(h) == utf8ToWide(target)) {
        lock_guard lock(state->control);
        if (state->enabled && !state->paused && !state->stopping && state->workspaceGen == gen) return h;
    }
    CloseHandle(h);
    return INVALID_HANDLE_VALUE;
}

Json LocalAgentControl::reply(const Json& p) {
    auto& id = str(p,"reqId");
    if (!id.empty()) for (auto& slot : state->slots) {
        lock_guard lock(slot.mu);
        if (slot.id != id || slot.done) continue;
        slot.answer = p;
        slot.done = true;
        slot.wake.notify_one();
        break;
    }
    return object({{"ok",true}});
}
Json LocalAgentControl::control(const Json& p, bool fromEditor) {
    auto& s = *state;
    const auto op = str(p,"op");
    if (op != "yield" && !fromEditor) return failure("Editor only");
    if (op == "yield") {
        int cooldownMs = p.get("cooldownMs") ? max(0,min(60000,p.get("cooldownMs")->asInt(5000))) : 5000;
        string reasonText = sanitizeLabel(str(p,"reason"),64);
        uint64_t epoch = 0;
        bool isPaused = false;
        int cancelledCount = 0;
        {
            lock_guard lock(s.control);
            epoch = ++s.controlEpoch;
            if (cooldownMs > 0) {
                ULONGLONG until = GetTickCount64() + ULONGLONG(cooldownMs);
                if (until > s.yieldCooldownUntil) s.yieldCooldownUntil = until;
            }
            isPaused = s.paused;
            for (auto& slot : s.slots) {
                lock_guard pending(slot.mu);
                if (slot.id.empty() || slot.done) continue;
                slot.cancelled = true;
                slot.activityEmitted = true;
                slot.cancelCode = "USER_YIELDED";
                slot.cancelError = "Interrupted by user in TeXline";
                slot.httpCode = 409;
                slot.done = true;
                slot.wake.notify_one();
                ++cancelledCount;
            }
        }
        s.broadcast(object({{"controlEpoch",double(epoch)},{"stage","cancelled"},{"phase","idle"},
                            {"error",reasonText.empty() ? "USER_YIELDED" : reasonText},
                            {"pdf",object({{"action","clear"},{"page",0}})}}));
        return object({{"ok",true},{"controlEpoch",double(epoch)},{"paused",isPaused},{"cancelledCount",cancelledCount}});
    }
    if (op == "pause") {
        uint64_t epoch = 0;
        int cancelledCount = 0;
        {
            lock_guard lock(s.control);
            s.paused = true;
            epoch = ++s.controlEpoch;
            for (auto& slot : s.slots) {
                lock_guard pending(slot.mu);
                if (slot.id.empty() || slot.done) continue;
                slot.cancelled = true;
                slot.activityEmitted = true;
                slot.cancelCode = "PAUSED_BY_USER";
                slot.cancelError = "Local agent control is paused by user";
                slot.httpCode = 409;
                slot.done = true;
                slot.wake.notify_one();
                ++cancelledCount;
            }
        }
        s.broadcast(object({{"controlEpoch",double(epoch)},{"stage","paused"},{"phase","idle"},
                            {"pdf",object({{"action","clear"},{"page",0}})}}));
        return object({{"ok",true},{"controlEpoch",double(epoch)},{"paused",true},{"cancelledCount",cancelledCount}});
    }
    if (op == "resume") {
        uint64_t epoch = 0;
        {
            lock_guard lock(s.control);
            s.paused = false;
            s.yieldCooldownUntil = 0;
            epoch = ++s.controlEpoch;
        }
        s.broadcast(object({{"controlEpoch",double(epoch)},{"stage","resumed"},{"phase","idle"}}));
        return object({{"ok",true},{"controlEpoch",double(epoch)},{"paused",false},{"cancelledCount",0}});
    }
    if (op == "telemetry") {
        auto act = p.get("activity");
        if (!act || act->type != Json::Object) return failure("Invalid activity payload");
        uint64_t epoch = 0;
        bool isPaused = false;
        {
            lock_guard lock(s.control);
            epoch = s.controlEpoch;
            isPaused = s.paused;
        }
        Json ev = *act;
        if (auto ce = ev.get("controlEpoch"); ce && ce->type == Json::Number && ce->num < double(epoch)) {
            return object({{"ok",true},{"controlEpoch",double(epoch)},{"paused",isPaused},{"cancelledCount",0}});
        }
        if (!ev.get("stage")) ev["stage"] = "progress";
        if (!ev.get("controlEpoch")) ev["controlEpoch"] = double(epoch);
        s.broadcast(ev);
        return object({{"ok",true},{"controlEpoch",double(epoch)},{"paused",isPaused},{"cancelledCount",0}});
    }
    return failure("Unsupported localAgent.control op");
}

namespace {
struct Client {
    const char* id;
    const wchar_t* relative;
    const wchar_t* binary;
    wstring path() const {
        auto home = env(binary ? L"USERPROFILE" : L"APPDATA");
        return home.empty() ? home : home+relative;
    }
};
constexpr Client clients[] = {
    {"codex",L"\\.codex\\config.toml",L"codex"},
    {"claudeCode",L"\\.claude.json",L"claude"},
    {"claudeDesktop",L"\\Claude\\claude_desktop_config.json",nullptr},
    {"cursor",L"\\.cursor\\mcp.json",L"cursor"},
    {"antigravity",L"\\.gemini\\config\\mcp_config.json",L"agy"}
};
mutex configLock;
struct Config {
    string status = "read_error", sha, bytes;
    explicit Config(const wstring& path) {
        WIN32_FILE_ATTRIBUTE_DATA info{};
        if (path.empty()) return;
        if (!GetFileAttributesExW(path.c_str(),GetFileExInfoStandard,&info)) {
            auto e = GetLastError();
            if (e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND) status = "absent";
            return;
        }
        if (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) return;
        if (info.nFileSizeHigh || info.nFileSizeLow > 512*1024) { status = "too_large"; return; }
        string raw;
        if (!readFileBytesFastW(path,raw,512*1024,true) || raw.size() != info.nFileSizeLow) return;
        if (!validUtf8(raw)) { status = "invalid_encoding"; return; }
        status = "loaded";
        sha = sha256Hex(raw);
        bytes = std::move(raw);
    }
};
bool existsFile(const wstring& path) {
    auto a = GetFileAttributesW(path.c_str());
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}
bool installed(const Client& c, const wstring& path) {
    auto folder = fs::path(path).parent_path();
    if (c.id == string_view("claudeCode")) folder /= L".claude";
    auto a = GetFileAttributesW(folder.c_str());
    if (a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY)) return true;
    auto local = env(L"LOCALAPPDATA");
    if (!c.binary) return !local.empty() && existsFile(local+L"\\AnthropicClaude\\claude.exe");
    if (c.id == string_view("cursor") && !local.empty() && existsFile(local+L"\\Programs\\cursor\\Cursor.exe")) return true;
    if (c.id == string_view("antigravity")) {
        auto agyDir = folder.parent_path() / L"antigravity";
        auto agyAttrs = GetFileAttributesW(agyDir.c_str());
        if (agyAttrs != INVALID_FILE_ATTRIBUTES && (agyAttrs & FILE_ATTRIBUTE_DIRECTORY)) return true;
        if (!local.empty() && existsFile(local+L"\\Programs\\Antigravity\\Antigravity.exe")) return true;
        auto progFiles = env(L"ProgramFiles");
        if (!progFiles.empty() && existsFile(progFiles+L"\\Antigravity\\Antigravity.exe")) return true;
    }
    // Do not include the document directory in the binary search.
    auto dirs = env(L"PATH");
    for (auto ext : {L".cmd",L".exe"}) {
        wchar_t found[MAX_PATH];
        if (SearchPathW(dirs.c_str(),c.binary,ext,MAX_PATH,found,nullptr)) return true;
        if (c.id == string_view("antigravity") && SearchPathW(dirs.c_str(),L"antigravity",ext,MAX_PATH,found,nullptr)) return true;
    }
    return false;
}

struct UserPath {
    DWORD type = REG_EXPAND_SZ;
    wstring path;
    bool read() {
        DWORD length = 0;
        constexpr DWORD flags = RRF_RT_REG_EXPAND_SZ | RRF_RT_REG_SZ | RRF_NOEXPAND;
        auto rc = RegGetValueW(HKEY_CURRENT_USER,L"Environment",L"Path",flags,&type,nullptr,&length);
        if (rc == ERROR_FILE_NOT_FOUND) { type = REG_EXPAND_SZ; return true; }
        if (rc != ERROR_SUCCESS || length > 131072) return false;
        path.resize(length/sizeof(wchar_t)+1);
        if (RegGetValueW(HKEY_CURRENT_USER,L"Environment",L"Path",flags,&type,path.data(),&length)) return false;
        path.resize(wcslen(path.c_str()));
        return true;
    }
    bool update(bool on) {
        auto bin = localPath(L"bin");
        wstring result;
        bool found = false, first = true;
        for (size_t i=0; i<path.size();) {
            auto end = path.find(L';',i);
            auto item = path.substr(i,end-i);
            wstring key = item;
            if (key.size() >= 2 && key.front() == '"' && key.back() == '"') key = key.substr(1,key.size()-2);
            while (!key.empty() && key.back() == '\\') key.pop_back();
            bool ours = !_wcsicmp(key.c_str(),bin.c_str()) || !_wcsicmp(key.c_str(),L"%LOCALAPPDATA%\\TeXline\\bin");
            if (!ours || (on && !found)) {
                if (!first) result += L';';
                result += item;
                first = false;
            }
            found |= ours;
            if (end == path.npos) break;
            i = end+1;
        }
        if (on && !found) {
            if (!result.empty()) result += L';';
            result += bin;
        }
        if (!path.empty() && path.back() == ';' && !result.empty()) result += L';';
        path.swap(result);
        return found;
    }
};
constexpr string_view shimHeader = "@echo off\r\n:: TeXline CLI shim\r\n";
string shimCommand() {
    string path;
    for (char c : wideToUtf8(executable())) {
        path += c;
        if (c == '%') path += '%';
    }
    return string(shimHeader) +
        "setlocal DisableDelayedExpansion\r\n"
        "for /f \"tokens=2 delims=:.\" %%a in ('chcp') do set \"_TL_CP=%%a\"\r\n"
        "chcp 65001 >nul\r\n\"" + path + "\" %*\r\n"
        "set \"_TL_RC=%ERRORLEVEL%\"\r\n"
        "if defined _TL_CP chcp %_TL_CP% >nul\r\n"
        "exit /b %_TL_RC%\r\n";
}
bool ownedShim(const string& text) {
    if (text.starts_with(shimHeader)) return true;
    constexpr string_view first = "@echo off\r\n\"", last = "\" %*\r\n";
    if (!text.starts_with(first) || !text.ends_with(last) || text.size() <= first.size()+last.size()) return false;
    auto path = text.substr(first.size(),text.size()-first.size()-last.size());
    if (path.find_first_of("\"\r\n") != string::npos || !validUtf8(path)) return false;
    auto name = lower(wideToUtf8(fs::path(utf8ToWide(path)).filename().wstring()));
    return name.starts_with("texline") && name.ends_with(".exe");
}
bool cliEnabled() {
    UserPath value;
    string text;
    return readFileBytesFastW(shim(),text,131072,true) && text == shimCommand() && value.read() && value.update(true);
}
} // namespace

Json LocalAgentControl::status() {
    auto& s = *state;
    bool en = false, al = false, pa = false;
    unsigned pt = 0;
    uint64_t ep = 0;
    string ws, er;
    {
        lock_guard lock(s.control);
        en = s.enabled; al = s.allow; pa = s.paused; pt = s.port; ep = s.controlEpoch;
        ws = s.workspace; er = s.error;
    }
    return object({{"enabled",en},{"allowAutoWrite",al},{"running",pt != 0},{"port",int(pt)},
                   {"paused",pa},{"controlEpoch",double(ep)},
                   {"exePath",wideToUtf8(executable())},{"discoveryPath",wideToUtf8(discovery())},
                   {"cliPathEnabled",cliEnabled()},{"cliShimPath",wideToUtf8(shim())},{"platform","windows"},
                   {"workspaceDir",ws},{"error",er}});
}

Json LocalAgentControl::detectClients() {
    lock_guard lock(configLock);
    Json list = Json::array();
    for (const auto& client : clients) {
        auto path = client.path();
        Config config(path);
        bool present = config.status != "absent";
        list.push(object({{"id",client.id},{"format",client.id == string_view("codex") ? "toml" : "json"},
                          {"configPath",wideToUtf8(path)},{"installed",present || installed(client,path)},
                          {"configExists",present},{"content",config.bytes},
                          {"status",config.status},{"sha256",config.sha}}));
    }
    return object({{"clients",list},{"exePath",wideToUtf8(executable())}});
}

Json LocalAgentControl::writeClientConfig(const Json& p) {
    lock_guard lock(configLock);
    wstring path, backup;
    for (const auto& c : clients) if (str(p,"clientId") == c.id) path = c.path();
    auto& content = get(p,"content");
    const bool absent = get(p,"expectAbsent").asBool();
    const auto expected = lower(str(p,"expectedSha256"));
    string error;
    if (path.empty() || content.type != Json::String || content.str.size() > 512*1024 || !validUtf8(content.str))
        error = "Invalid client or configuration";
    else if ((p.get("expectAbsent") && get(p,"expectAbsent").type != Json::Bool) ||
             (absent ? p.get("expectedSha256") != nullptr : expected.size() != 64 || expected.find_first_not_of(hexDigits) != string::npos))
        error = "Expected a SHA-256 or expectAbsent";
    else {
        auto dir = fs::path(path).parent_path();
        auto parent = dir.parent_path();
        DWORD attrs = GetFileAttributesW(dir.c_str());
        DWORD parentAttrs = str(p,"clientId") == "antigravity" ? GetFileAttributesW(parent.c_str()) : INVALID_FILE_ATTRIBUTES;
        if ((attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) ||
            (parentAttrs != INVALID_FILE_ATTRIBUTES && (parentAttrs & FILE_ATTRIBUTE_REPARSE_POINT))) error = "Redirected client folder";
        else {
            Config current(path);
            if (absent ? current.status != "absent" : current.status != "loaded" || expected != current.sha)
                error = "Configuration changed or unreadable";
            else if (!absent) {
                if (!save(path+L".bak",current.bytes)) error = "Cannot back up configuration";
                else backup = path+L".bak";
            }
            if (error.empty() && !save(path,content.str,true,absent)) error = "Cannot write configuration";
        }
    }
    return object({{"ok",error.empty()},{"path",wideToUtf8(path)},{"backupPath",wideToUtf8(backup)},
                   {"sha256",error.empty() ? sha256Hex(content.str) : ""},{"error",error}});
}

Json LocalAgentControl::setCliPath(bool on) {
    lock_guard lock(configLock);
    auto file = shim();
    auto command = shimCommand();
    UserPath value;
    string error;
    if (file.empty() || !value.read()) error = "Cannot read user PATH";
    else {
        auto original = value.path;
        value.update(on);
        auto attrs = GetFileAttributesW(file.c_str());
        auto lastError = GetLastError();
        bool present = attrs != INVALID_FILE_ATTRIBUTES;
        string current;
        if (!present && lastError != ERROR_FILE_NOT_FOUND && lastError != ERROR_PATH_NOT_FOUND) error = "Cannot inspect CLI shim";
        else if (present && ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) || !readFileBytesFastW(file,current,131072,true) ||
                             !ownedShim(current))) error = "Existing CLI shim belongs to another application";
        else if (on && current != command && !save(file,command,true,!present)) error = "Cannot create CLI shim";
        else if (original != value.path && RegSetKeyValueW(HKEY_CURRENT_USER,L"Environment",L"Path",value.type,value.path.c_str(),
                                                          DWORD((value.path.size()+1)*sizeof(wchar_t))) != ERROR_SUCCESS) {
            if (on && !present) DeleteFileW(file.c_str());
            error = "Cannot update user PATH";
        } else {
            if (!on && present && !DeleteFileW(file.c_str())) error = "Cannot remove CLI shim";
            if (original != value.path) SendMessageTimeoutW(HWND_BROADCAST,WM_SETTINGCHANGE,0,reinterpret_cast<LPARAM>(L"Environment"),
                                                           SMTO_ABORTIFHUNG,1000,nullptr);
        }
    }
    return object({{"ok",error.empty()},{"cliPathEnabled",cliEnabled()},{"cliShimPath",wideToUtf8(file)},{"error",error}});
}

namespace {
struct Internet {
    HINTERNET h;
    ~Internet() { if (h) WinHttpCloseHandle(h); }
};
Json postLocal(const wchar_t* path, const string& payload, int receiveTimeoutMs) {
    if (payload.size() > maxBody) return failure("Request too large");
    string bytes;
    Json info;
    if (!readFileBytesFastW(discovery(),bytes,65536,true) || !parse(bytes,info)) return failure(offline);
    wipe(bytes);
    auto port = get(info,"port").asNumber();
    auto& token = info["token"].str;
    if (!(port >= 1 && port <= 65535 && floor(port) == port) || token.size()!=64 ||
        token.find_first_not_of(hexDigits)!=token.npos) return failure(offline);
    // Never send the bearer token through a proxy or follow redirects.
    Internet session{WinHttpOpen(L"TeXline",WINHTTP_ACCESS_TYPE_NO_PROXY,nullptr,nullptr,0)};
    if (!session.h || !WinHttpSetTimeouts(session.h,1500,1500,10000,receiveTimeoutMs)) return failure(offline);
    Internet conn{WinHttpConnect(session.h,L"127.0.0.1",INTERNET_PORT(port),0)};
    if (!conn.h) return failure(offline);
    Internet request{WinHttpOpenRequest(conn.h,L"POST",path,nullptr,nullptr,nullptr,0)};
    DWORD disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    if (!request.h || !WinHttpSetOption(request.h,WINHTTP_OPTION_DISABLE_FEATURE,&disable,sizeof(disable))) return failure(offline);
    auto headers = L"Host: 127.0.0.1:"+to_wstring(int(port))+L"\r\nContent-Type: application/json\r\nAuthorization: Bearer ";
    headers.append(token.begin(),token.end());
    wipe(token);
    string bodyCopy = payload;
    bool sent = WinHttpSendRequest(request.h,headers.c_str(),DWORD(headers.size()),bodyCopy.data(),DWORD(bodyCopy.size()),DWORD(bodyCopy.size()),0);
    wipe(headers);
    if (!sent || !WinHttpReceiveResponse(request.h,nullptr)) return failure(offline);
    for (;;) {
        DWORD n = 0;
        char buf[16384];
        if (!WinHttpReadData(request.h,buf,sizeof(buf),&n)) return failure("Cannot read local response");
        if (!n) break;
        if (bytes.size()+n > 64*1024*1024) return failure("Response too large");
        bytes.append(buf,n);
    }
    Json response;
    if (!parse(bytes,response) || get(response,"ok").type != Json::Bool) return failure("Invalid local response");
    return response;
}

Json call(const string& name, const Json& args, const Json& meta = Json()) {
    if (!toolSchema(name) || args.type != Json::Object) return failure("Unknown tool or invalid arguments");
    Json body = object({{"tool",name},{"args",args}});
    if (meta.type == Json::Object && !meta.obj.empty()) body["meta"] = meta;
    return postLocal(L"/rpc",body.dump(),extendedWait(name,args) ? 96000 : 26000);
}

void cancelRemote(const string& operationId) {
    if (operationId.empty()) return;
    postLocal(L"/cancel",object({{"operationId",operationId}}).dump(),1500);
}

struct McpSession {
    string sessionId;
    string clientName;
    string clientVersion;
    bool silentProbe = false;
    McpSession() : sessionId(randomHex(8)) {}
    Json clientJson() const {
        return buildClientMeta(clientName,clientVersion,sessionId,"mcp");
    }
};

Json mcpCall(const Json& params, const McpSession& session, const string& operationId) {
    auto& name = str(params,"name");
    auto args = params.get("arguments");
    bool silent = session.silentProbe || get(get(params,"_meta"),"silent").asBool(false);
    Json meta = object({{"client",session.clientJson()},{"operationId",operationId},{"silent",silent}});
    auto response = call(name,args ? *args : Json::object(),meta);
    bool ok = get(response,"ok").asBool();
    Json result = std::move(response["result"]);
    string png;
    if (ok && (name == "inspect_pdf_region" || name == "render_pdf_page") && !str(result,"pngBase64").empty()) {
        png = std::move(result["pngBase64"].str);
        result.obj.erase("pngBase64");
    }
    Json content = Json::array();
    auto text = !ok && !str(response,"error").empty() ? str(response,"error") : result.dump();
    content.push(object({{"type","text"},{"text",text}}));
    if (!png.empty()) content.push(object({{"type","image"},{"data",png},{"mimeType","image/png"}}));
    return object({{"content",content},{"isError",!ok}});
}

string mcpReply(const Json& req, bool valid, McpSession& session, const string& operationId) {
    auto& method = str(req,"method");
    auto& params = get(req,"params");
    Json out = object({{"jsonrpc","2.0"},{"id",get(req,"id")}});
    if (!valid || str(req,"jsonrpc") != "2.0" || method.empty())
        out["error"] = object({{"code",valid ? -32600 : -32700},{"message",valid ? "Invalid Request" : "Parse error"}});
    else if (!req.get("id") || method == "notifications/initialized" || method == "notifications/cancelled") return {};
    else if (method == "initialize") {
        const auto& info = get(params,"clientInfo");
        session.clientName = sanitizeLabel(str(info,"name"),40);
        session.clientVersion = sanitizeLabel(str(info,"version"),32);
        session.silentProbe = get(info,"silent").asBool(false);
        out["result"] = object({{"protocolVersion",get(params,"protocolVersion").asString("2025-03-26")},
                                {"capabilities",object({{"tools",Json::object()}})},
                                {"serverInfo",object({{"name","texline"},{"version",TEXLINE_VERSION_STR}})},
                                {"instructions","Use get_paper_map for project structure and explicit references. Keep inferred dependencies separate. Compile, run preflight and inspect rendered PDF regions or trace layout impact. Propose edits to the Track Changes review queue and revert an agent turn cleanly if needed. Never silently overwrite .tex files. Navigate source and PDF together and verify the revised output."}});
    } else if (method == "ping") out["result"] = Json::object();
    else if (method == "tools/list") out["result"] = object({{"tools",tools()}});
    else if (method == "tools/call") out["result"] = mcpCall(params,session,operationId);
    else out["error"] = object({{"code",-32601},{"message","Method not found"}});
    return out.dump();
}

string idKey(const Json* id) {
    return (!id || id->type == Json::Null) ? string{} : id->dump();
}

struct Input {
    HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
    string pending;
    bool console = false;
    explicit Input(bool interactive = false) {
        DWORD mode;
        console = interactive && GetConsoleMode(handle,&mode);
    }
    bool readMore() {
        if (console) {
            wchar_t line[4096];
            DWORD count = 0;
            if (!ReadConsoleW(handle,line,4096,&count,nullptr) || !count || line[0] == 26) return false;
            pending += wideToUtf8(wstring(line,count));
            return true;
        }
        char buf[8192];
        DWORD n;
        if (!ReadFile(handle,buf,sizeof(buf),&n,nullptr) || !n) return false;
        pending.append(buf,n);
        return true;
    }
    bool line(string& text, size_t limit) {
        size_t end, start = 0;
        while ((end=pending.find('\n',start)) == string::npos) {
            start = pending.size();
            if (start > limit || !readMore()) return false;
        }
        if (end > limit) return false;
        text.assign(pending,0,end);
        pending.erase(0,end+1);
        if (!text.empty() && text.back() == '\r') text.pop_back();
        return true;
    }
};

int mcp(HANDLE output) {
    static constexpr size_t maxPendingQueue = 64;
    static constexpr size_t maxCancelledKeys = 128;
    struct WorkItem {
        Json req;
        bool valid = false;
        bool framed = false;
        bool isToolCall = false;
        bool silentCall = false;
        string key;
        string opId;
    };
    mutex qMu, outMu;
    condition_variable qCv;
    deque<WorkItem> queue;
    deque<string> cancelledOrder;
    unordered_set<string> cancelledKeys;
    string runningKey, runningOpId;
    bool eof = false, writeFailed = false;
    McpSession session;

    auto writeReply = [&](bool framed, string payload) -> bool {
        if (payload.empty()) return true;
        lock_guard olk(outMu);
        if (framed) {
            return writeBytes(output,"Content-Length: "+to_string(payload.size())+"\r\n\r\n") && writeBytes(output,payload);
        }
        payload += '\n';
        return writeBytes(output,payload);
    };
    auto recordCancelledKeyLocked = [&](const string& key) {
        if (key.empty() || cancelledKeys.count(key)) return;
        if (cancelledOrder.size() >= maxCancelledKeys) {
            cancelledKeys.erase(cancelledOrder.front());
            cancelledOrder.pop_front();
        }
        cancelledOrder.push_back(key);
        cancelledKeys.insert(key);
    };
    auto eraseCancelledKeyLocked = [&](const string& key) -> bool {
        if (key.empty()) return false;
        auto it = cancelledKeys.find(key);
        if (it == cancelledKeys.end()) return false;
        cancelledKeys.erase(it);
        auto qit = find(cancelledOrder.begin(),cancelledOrder.end(),key);
        if (qit != cancelledOrder.end()) cancelledOrder.erase(qit);
        return true;
    };

    thread executor([&] {
        for (;;) {
            WorkItem item;
            {
                unique_lock lk(qMu);
                qCv.wait(lk,[&]{ return !queue.empty() || eof || writeFailed; });
                if (writeFailed || (queue.empty() && eof)) return;
                item = std::move(queue.front());
                queue.pop_front();
                if (eraseCancelledKeyLocked(item.key)) continue;
                runningKey = item.key;
                runningOpId = item.opId;
            }
            auto result = mcpReply(item.req,item.valid,session,item.opId);
            {
                lock_guard lk(qMu);
                runningKey.clear();
                runningOpId.clear();
                eraseCancelledKeyLocked(item.key);
            }
            if (!writeReply(item.framed,std::move(result))) {
                lock_guard lk(qMu);
                writeFailed = true;
                queue.clear();
                return;
            }
        }
    });

    Input input;
    string text;
    bool readError = false;
    while (input.line(text,maxBody+4096)) {
        if (trim(text).empty()) continue;
        bool framed = lower(text.substr(0,15)) == "content-length:";
        if (framed) {
            unsigned length;
            if (!decimal(trim(string_view(text).substr(15)),length) || length>maxBody+4096) { readError = true; break; }
            bool hdrOk = true;
            do { if (!input.line(text,8192)) { hdrOk = false; break; } } while (!text.empty());
            if (!hdrOk) { readError = true; break; }
            while (input.pending.size() < length) if (!input.readMore()) { readError = true; break; }
            if (readError) break;
            text.assign(input.pending,0,length);
            input.pending.erase(0,length);
        }
        Json req;
        bool valid = parse(text,req) && req.type == Json::Object;
        if (valid && str(req,"jsonrpc") == "2.0") {
            const auto& method = str(req,"method");
            if (method == "notifications/cancelled") {
                auto key = idKey(get(req,"params").get("requestId"));
                string opToCancel;
                if (!key.empty()) {
                    lock_guard lk(qMu);
                    if (key == runningKey && !runningOpId.empty()) opToCancel = runningOpId;
                    else recordCancelledKeyLocked(key);
                }
                if (!opToCancel.empty()) cancelRemote(opToCancel);
                continue;
            }
            if (!req.get("id") || method == "notifications/initialized") continue;
        }
        WorkItem item;
        item.req = std::move(req);
        item.valid = valid;
        item.framed = framed;
        item.key = valid ? idKey(item.req.get("id")) : string{};
        item.isToolCall = valid && str(item.req,"method") == "tools/call";
        item.silentCall = item.isToolCall && get(get(get(item.req,"params"),"_meta"),"silent").asBool(false);
        item.opId = "op-" + randomHex(8);
        bool overflow = false;
        bool stopReading = false;
        {
            lock_guard lk(qMu);
            if (writeFailed) stopReading = true;
            else if (queue.size() >= maxPendingQueue) overflow = true;
            else queue.push_back(std::move(item));
        }
        if (stopReading) break;
        if (overflow) {
            Json busy = object({{"jsonrpc","2.0"},{"id",get(item.req,"id")},
                                {"error",object({{"code",-32001},{"message","Server busy: too many pending requests"}})}});
            if (!writeReply(item.framed,busy.dump())) {
                lock_guard lk(qMu);
                writeFailed = true;
                queue.clear();
                break;
            }
            continue;
        }
        qCv.notify_one();
    }
    string cancelOnExit;
    {
        lock_guard lk(qMu);
        eof = true;
        if (readError || writeFailed) {
            queue.clear();
            cancelOnExit = runningOpId;
        } else {
            // Drop unstarted non-silent tool calls on stdin EOF so disconnect
            // never drains long queued mutations indefinitely, while preserving
            // fast protocol/probe batches (initialize, tools/list, silent testMcp).
            deque<WorkItem> kept;
            for (auto& qItem : queue) {
                if (!qItem.isToolCall || qItem.silentCall) kept.push_back(std::move(qItem));
            }
            queue.swap(kept);
        }
    }
    if (!cancelOnExit.empty()) cancelRemote(cancelOnExit);
    qCv.notify_one();
    if (executor.joinable()) executor.join();
    return (!readError && !writeFailed && input.pending.empty()) ? 0 : 1;
}

bool writePng(const wstring& path, const string& png) {
    DWORD n = 0;
    if (!CryptStringToBinaryA(png.data(),DWORD(png.size()),CRYPT_STRING_BASE64,nullptr,&n,nullptr,nullptr)) return false;
    string bytes(n,0);
    if (!CryptStringToBinaryA(png.data(),DWORD(png.size()),CRYPT_STRING_BASE64,reinterpret_cast<BYTE*>(bytes.data()),&n,nullptr,nullptr)) return false;
    bytes.resize(n);
    if (!bytes.starts_with("\x89PNG\r\n\x1a\n")) { SetLastError(ERROR_INVALID_DATA); return false; }
    HANDLE file = CreateFileW(path.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    bool ok = writeBytes(file,bytes) && FlushFileBuffers(file);
    CloseHandle(file);
    if (!ok) DeleteFileW(path.c_str());
    return ok;
}

Json cli(int argc, wchar_t** argv) {
    auto cmd = argc >= 3 ? wideToUtf8(argv[2]) : "help";
    if (cmd == "help" || cmd == "--help") return object({{"ok",true},{"usage","texline ctl state | outline | map [--view name] [--key key] [--node-id ID] [--offset N] [--limit N] | compile [--engine auto|pdflatex|xelatex|lualatex|latexmk] | preflight | inspect --line N [--file rel] [--context px] [--dpi D] [--reveal-pdf] [--out png] | page --page P [--dpi D] [--reveal-pdf] [--out png] | propose [--file rel] [--summary text] [--apply-and-diff] (--json path | --stdin) | jump --line N [--file rel] [--no-sync] [--focus-pdf] | impact [--line N] [--file rel] | revert [--turn-id ID] | help | --help"}});
    struct CliCommand { const char* sub; const char* tool; };
    constexpr CliCommand commands[] = {
        {"state","get_workspace_state"},
        {"outline","get_structure"},
        {"map","get_paper_map"},
        {"compile","compile"},
        {"preflight","run_preflight"},
        {"inspect","inspect_pdf_region"},
        {"page","render_pdf_page"},
        {"propose","propose_edit"},
        {"jump","navigate"},
        {"impact","trace_impact"},
        {"revert","revert_agent_turn"},
    };
    auto it = find_if(begin(commands),end(commands),[&](const CliCommand& c){ return cmd == c.sub; });
    if (it == end(commands)) return failure("Unknown subcommand");
    const auto* toolPtr = findTool(it->tool);
    if (!toolPtr) return failure("Unknown subcommand");
    const auto& tool = *toolPtr;
    const auto& schema = get(tool,"inputSchema");
    const auto& properties = get(schema,"properties");
    auto args = Json::object();
    wstring output, source;
    bool useStdin = false;
    for (int i=3; i<argc; ++i) {
        auto flag = wideToUtf8(argv[i]);
        if (cmd == "jump" && flag == "--no-sync") args["sync_pdf"] = false;
        else if (cmd == "jump" && flag == "--focus-pdf") args["focus_pdf"] = true;
        else if ((cmd == "inspect" || cmd == "page") && flag == "--reveal-pdf") args["reveal_pdf"] = true;
        else if (cmd == "propose" && flag == "--apply-and-diff") args["apply_and_diff"] = true;
        else if (cmd == "propose" && flag == "--stdin") useStdin = true;
        else {
            if (!flag.starts_with("--") || ++i == argc) return failure("Invalid option or missing value");
            auto key = flag.substr(2);
            if (key == "context") key = "context_px";
            else if (key == "turn-id") key = "turn_id";
            else if (key == "node-id") key = "node_id";
            auto value = wideToUtf8(argv[i]);
            if (key == "out" && (cmd == "inspect" || cmd == "page") && !value.empty()) output = argv[i];
            else if (cmd == "propose" && key == "json") source = argv[i];
            else if (key == "hunks" || key == "apply_and_diff" || key == "sync_pdf" || key == "focus_pdf" || key == "reveal_pdf" || !properties.get(key)) return failure("Unsupported option");
            else if (str(get(properties,key.c_str()),"type") == "integer") {
                unsigned n = 0;
                if (!decimal(value,n) || (!n && key != "context_px" && key != "offset") || n > INT_MAX) return failure("Invalid number");
                args[key] = int(n);
            } else {
                if (key == "engine" && !validEngine(schema,value)) return failure("Invalid engine");
                args[key] = value;
            }
        }
    }
    if (cmd == "propose") {
        if (useStdin != source.empty()) return failure("Use --stdin or --json path");
        string bytes;
        if (useStdin) {
            Input input(true);
            while (input.readMore()) if (input.pending.size() > maxBody) return failure("Input too large");
            bytes = std::move(input.pending);
        } else if (!readFileBytesFastW(source,bytes,maxBody)) return failure("Cannot read proposal");
        if (bytes.starts_with("\xef\xbb\xbf")) bytes.erase(0,3);
        Json proposal;
        if (!parse(bytes,proposal)) return failure("Invalid proposal JSON");
        if (proposal.type == Json::Array) args["hunks"] = std::move(proposal);
        else args.obj.merge(proposal.obj);
        if (get(args,"hunks").arr.empty()) return failure("Expected hunks");
    }
    for (auto& key : get(schema,"required").arr) if (!args.get(key.str)) return failure("Missing --"+key.str);
    if (!output.empty()) {
        fs::path path(output);
        if (_wcsicmp(path.extension().c_str(),L".png") || path.relative_path().native().find(L':') != wstring::npos)
            return failure("--out must end in .png");
        if (GetFileAttributesW(output.c_str()) != INVALID_FILE_ATTRIBUTES) return failure("Output file already exists");
    }
    Json meta = object({{"client",buildClientMeta("CLI",TEXLINE_VERSION_STR,"","cli")},{"operationId","cli-"+randomHex(6)}});
    auto response = call(str(tool,"name"),args,meta);
    if (!output.empty() && get(response,"ok").asBool()) {
        auto& result = response["result"];
        if (!writePng(output,str(result,"pngBase64"))) {
            auto code = GetLastError();
            return failure(code == ERROR_FILE_EXISTS || code == ERROR_ALREADY_EXISTS ?
                           "Output file already exists" : "Cannot decode or save PNG");
        }
        result.obj.erase("pngBase64");
    }
    return response;
}
} // namespace

int LocalAgentControl::headless(int argc, wchar_t** argv) {
    bool bridge = wcscmp(argv[1],L"--mcp") == 0;
    auto out = GetStdHandle(STD_OUTPUT_HANDLE);
    auto in = GetStdHandle(STD_INPUT_HANDLE);
    if (!bridge) {
        const bool needOut = GetFileType(out) == FILE_TYPE_UNKNOWN;
        const bool needIn = GetFileType(in) == FILE_TYPE_UNKNOWN;
        if ((needOut || needIn) && AttachConsole(ATTACH_PARENT_PROCESS)) {
            if (needOut) out = GetStdHandle(STD_OUTPUT_HANDLE);
            if (!needIn) SetStdHandle(STD_INPUT_HANDLE,in);
        }
    }
    auto print = [out](const string& text) {
        DWORD mode;
        if (!GetConsoleMode(out,&mode)) return writeBytes(out,text);
        auto wide = utf8ToWide(text);
        for (size_t pos = 0; pos < wide.size();) {
            DWORD count = 0, chunk = DWORD(min<size_t>(8192,wide.size()-pos));
            if (!WriteConsoleW(out,wide.data()+pos,chunk,&count,nullptr) || !count) return false;
            pos += count;
        }
        return true;
    };
    try {
        if (bridge) return mcp(out);
        auto result = cli(argc,argv);
        return print(result.dump()+"\n") && get(result,"ok").asBool() ? 0 : 1;
    } catch (...) {
        if (!bridge) print("{\"ok\":false,\"error\":\"Local command failed\"}\n");
        return 1;
    }
}

Json LocalAgentControl::testMcp() {
    auto start = GetTickCount64();
    // runProcessArgs restricts handle inheritance to the three anonymous
    // pipes, uses CREATE_NO_WINDOW and reaps the job on timeout.
    auto proc = runProcessArgs(executable(),{L"--mcp"},L"",R"probe({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"texline","silent":true,"version":")probe" TEXLINE_VERSION_STR R"probe("}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_workspace_state","arguments":{},"_meta":{"silent":true}}}
)probe",5000);
    const auto& output = str(proc,"stdout");
    Json results[3];
    size_t pos = 0;
    bool ok = get(proc,"ok").asBool();
    for (int i=0; ok && i<3; ++i) {
        auto end = output.find('\n',pos);
        Json msg;
        ok = end != output.npos && parse(output.substr(pos,end-pos),msg) && str(msg,"jsonrpc") == "2.0" &&
             get(msg,"id").asNumber() == i+1 && get(msg,"result").type == Json::Object;
        if (ok) results[i] = std::move(msg["result"]);
        pos = end+1;
    }
    const auto& version = str(get(results[0],"serverInfo"),"version");
    int count = int(get(results[1],"tools").arr.size());
    ok = ok && !version.empty() && count == int(tools().arr.size()) && get(results[2],"isError").type == Json::Bool;
    bool connected = ok && !get(results[2],"isError").b;
    auto& blocks = get(results[2],"content").arr;
    return object({{"ok",ok},{"latencyMs",int64_t(GetTickCount64()-start)},{"serverVersion",version},{"toolCount",count},
                   {"connected",connected},{"error",connected ? "" : ok && !blocks.empty() ? str(blocks.front(),"text") : "MCP self-test failed"}});
}
} // namespace texline
