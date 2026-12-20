#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include "companion_server.h"
#include "extra_ops.h"
#include "version_gen.h"
#include <algorithm>
#include <charconv>
#include <cstring>
#include <climits>
#include <cctype>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <stdexcept>

namespace texline {
namespace fs = std::filesystem;
namespace companion {
using namespace std;
using Path = fs::path;
constexpr size_t maxReview = 64 * 1024 * 1024, maxMessage = 16 * 1024 * 1024;
const string bom = "\xef\xbb\xbf";

Json obj(initializer_list<pair<const string, Json>> kv = {}) {
    Json j = Json::object();
    j.obj.insert(kv);
    return j;
}
Json ok(bool yes = true) { return obj({{"ok",yes}}); }
const Json& field(const Json& p, string_view key) {
    static const Json empty;
    auto v = p.get(string(key));
    return v ? *v : empty;
}
string str(const Json& p, string_view key, const string& fallback = {}) {
    const auto& v = field(p,key).str;
    return v.empty() ? fallback : v;
}
bool flag(const Json& p, string_view key, bool fallback = false) {
    return field(p,key).asBool(fallback);
}
int number(const Json& p, string_view key, int fallback = 0) {
    auto n = field(p,key).asNumber(fallback);
    return n >= INT_MIN && n <= INT_MAX ? int(n) : fallback;
}
string lower(string s) {
    for (auto& c : s) if (c >= 'A' && c <= 'Z') c += 'a'-'A';
    return s;
}
string trim(const string& s) {
    auto a = s.find_first_not_of(" \t");
    return a == string::npos ? "" : s.substr(a,s.find_last_not_of(" \t")-a+1);
}
bool validUpgrade(const string& connection, const string& key) {
    string decoded;
    if (key.size()!=24 || !decodeBase64Strict(key,decoded,16) || decoded.size()!=16 || encodeBase64(decoded)!=key)
        return false;
    istringstream tokens(connection);
    for (string token; getline(tokens,token,','); ) if (lower(trim(token))=="upgrade") return true;
    return false;
}
bool utf8(const string& s) {
    return s.empty() || (s.size() <= INT_MAX && MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),int(s.size()),nullptr,0));
}
bool parse(const string& bytes, Json& j) {
    // Bound recursion before handing untrusted JSON to the desktop parser.
    int depth = 0;
    bool quoted = false, escape = false;
    for (char c : bytes) {
        if (escape) { escape = false; continue; }
        if (quoted && c == '\\') { escape = true; continue; }
        if (c == '"') quoted = !quoted;
        else if (!quoted && (c == '{' || c == '[') && ++depth > 96) return false;
        else if (!quoted && (c == '}' || c == ']') && --depth < 0) return false;
    }
    Json::Parser parser{bytes};
    if (depth || quoted || !parser.parseValue(j)) return false;
    parser.skipWs();
    return parser.pos == bytes.size() && utf8(j.dump());
}
string randomBytes(size_t count) {
    string bytes(count,0);
    if (BCryptGenRandom(nullptr,reinterpret_cast<PUCHAR>(bytes.data()),ULONG(count),BCRYPT_USE_SYSTEM_PREFERRED_RNG))
        throw runtime_error("random generator failed");
    return bytes;
}
string freshToken() {
    auto bytes = randomBytes(24);
    auto token = encodeBase64(bytes);
    SecureZeroMemory(bytes.data(),bytes.size());
    replace(token.begin(),token.end(),'+','-');
    replace(token.begin(),token.end(),'/','_');
    return token;
}
string uuid() {
    auto b = randomBytes(16);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    string s;
    const char* hex = "0123456789abcdef";
    for (int i = 0; i < 16; ++i) {
        if (i == 4 || i == 6 || i == 8 || i == 10) s += '-';
        unsigned char c = b[i];
        s += hex[c >> 4]; s += hex[c & 15];
    }
    return s;
}
bool digest(const string& s) {
    return s.size() == 64 && s.find_first_not_of("0123456789abcdef") == string::npos;
}
string acceptKey(const string& key) {
    string data = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    string out(20,0);
    DWORD size = DWORD(out.size());
    if (!CryptHashCertificate(0,CALG_SHA1,0,reinterpret_cast<BYTE*>(data.data()),DWORD(data.size()),
                              reinterpret_cast<BYTE*>(out.data()),&size)) throw runtime_error("SHA1 failed");
    return encodeBase64(out);
}
bool local(const string& host, IN_ADDR& ip) {
    if (host.find('\0') != string::npos || InetPtonA(AF_INET,host.c_str(),&ip) != 1) return false;
    if (host == "127.0.0.1") return true;
    auto value = ntohl(ip.s_addr);
    if (value >> 24 != 10 && value >> 16 != 0xc0a8 && value >> 16 != 0xa9fe && value >> 20 != 0xac1) return false;
    ULONG n = 0;
    if (GetAdaptersInfo(nullptr,&n) != ERROR_BUFFER_OVERFLOW) return false;
    vector<BYTE> storage(n);
    auto adapters = reinterpret_cast<IP_ADAPTER_INFO*>(storage.data());
    if (GetAdaptersInfo(adapters,&n) != NO_ERROR) return false;
    for (auto a = adapters; a; a = a->Next) {
        MIB_IFROW row{};
        row.dwIndex = a->Index;
        if (GetIfEntry(&row) != NO_ERROR || row.dwOperStatus != IF_OPER_STATUS_OPERATIONAL) continue;
        for (auto p = &a->IpAddressList; p; p = p->Next) if (p->IpAddress.String == host) return true;
    }
    return false;
}

struct Handle {
    HANDLE h;
    explicit Handle(HANDLE handle) : h(handle) {}
    ~Handle() { close(); }
    Handle(const Handle&) = delete;
    void close() {
        if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h);
        h = nullptr;
    }
};
string pathText(const Path& p) { return wideToUtf8(p.wstring()); }
string ext(const Path& p) { return lower(pathText(p.extension())); }
bool same(const Path& a, const Path& b) {
    return CompareStringOrdinal(a.c_str(),-1,b.c_str(),-1,TRUE) == CSTR_EQUAL;
}
bool inside(Path p, const Path& root) {
    while (!p.empty()) {
        if (same(p,root)) return true;
        if (p == p.root_path()) break;
        p = p.parent_path();
    }
    return false;
}
struct Denied : runtime_error {
    explicit Denied(const char* reason="path outside workspace root") : runtime_error(reason) {}
};
Path rawPath(const string& text) {
    if (text.empty() || !utf8(text) || text.find('\0') != string::npos) throw Denied("invalid Windows path");
    Path p(utf8ToWide(text));
    p.make_preferred();
    const auto& w = p.native();
    if (w.starts_with(L"\\\\") || w.find(L':',p.is_absolute() ? 2 : 0) != wstring::npos ||
        (!p.is_absolute() && p.has_root_path())) throw Denied("invalid Windows path");
    for (const auto& c : p.relative_path()) {
        auto v = c.wstring();
        if (v.empty() || v == L"." || v == L"..") continue;
        if (v.back() == L' ' || v.back() == L'.' || v.find_first_of(L"<>\"|?*") != wstring::npos) throw Denied("invalid Windows path");
        auto base = lower(trim(wideToUtf8(v.substr(0,v.find(L'.')))));
        if (base == "con" || base == "prn" || base == "aux" || base == "nul" || base == "conin$" || base == "conout$" ||
            (base.size() == 4 && (base.starts_with("com") || base.starts_with("lpt")) && isdigit((unsigned char)base[3]))) throw Denied("invalid Windows path");
    }
    return p;
}
Path resolvedHandle(HANDLE handle) {
    if (handle == INVALID_HANDLE_VALUE) throw Denied();
    wstring name(32768,0);
    DWORD n = GetFinalPathNameByHandleW(handle,name.data(),DWORD(name.size()),FILE_NAME_NORMALIZED);
    if (!n || n >= name.size()) throw Denied();
    name.resize(n);
    return Path(name.starts_with(L"\\\\?\\") ? name.substr(4) : name);
}
Path real(const Path& p) {
    Handle h(CreateFileW(p.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
                         nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr));
    return resolvedHandle(h.h);
}
// Check every existing component, including dangling links. Rebase the
// relative suffix on the owner's directory, never on a client drive spelling.
Path checked(const Path& root, const string& text, bool mutate = false) {
    Path p = rawPath(text);
    p = (root / p).lexically_normal();
    if (!p.has_filename()) p = p.parent_path();
    if (root.empty() || !inside(p,root) || (mutate && same(p,root))) throw Denied();
    Path last = p;
    bool found = false;
    for (auto a = p;; a = a.parent_path()) {
        DWORD attr = GetFileAttributesW(a.c_str());
        if (attr == INVALID_FILE_ATTRIBUTES) {
            auto err = GetLastError();
            if (same(a,root) || (err != ERROR_FILE_NOT_FOUND && err != ERROR_PATH_NOT_FOUND)) throw Denied();
        } else {
            if (isRedirectingReparsePointAttrW(a.wstring(),attr)) throw Denied();
            if (!found) { last = a; found = true; }
        }
        if (same(a,root)) break;
    }
    auto resolved = real(last);
    if (!inside(resolved,root) || (mutate && same(last,p) && same(resolved,root))) throw Denied();
    return p;
}
Json metadata(const Path& p) {
    WIN32_FILE_ATTRIBUTE_DATA d{};
    if (!GetFileAttributesExW(p.c_str(),GetFileExInfoStandard,&d)) return obj({{"exists",false}});
    ULARGE_INTEGER t{}, n{};
    t.LowPart = d.ftLastWriteTime.dwLowDateTime; t.HighPart = d.ftLastWriteTime.dwHighDateTime;
    n.LowPart = d.nFileSizeLow; n.HighPart = d.nFileSizeHigh;
    return obj({{"exists",true},{"isDir",bool(d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)},
                {"mtimeMs",int64_t(t.QuadPart/10000)-int64_t(11644473600000LL)},{"size",double(n.QuadPart)}});
}
string readBytes(const Path& file, size_t maxBytes = 128 * 1024 * 1024) {
    string bytes;
    if (!readFileBytesFastW(file.wstring(),bytes,maxBytes,true)) throw runtime_error("file read failed");
    return bytes;
}
Json written(const Path& file, const string& bytes) {
    Json r = metadata(file);
    r["stat"] = Json(r);
    r["ok"] = true; r["path"] = pathText(file); r["sha256"] = sha256Hex(bytes);
    return r;
}
Json atomicWrite(const Path& root, const Path& file, const string& bytes, const string& expected = {}) {
    checked(root,pathText(file),true);
    fs::create_directories(file.parent_path());
    const bool exclusive = expected == "__ABSENT__" || (expected.empty() && ext(file)==".tex");
    bool conflict = false;
    string error, actual;
    auto validate = [&] {
        try { checked(root,pathText(file),true); return true; }
        catch (...) { return false; }
    };
    if (!writeFileUtf8Atomic(file.wstring(),bytes,error,false,exclusive,&conflict,exclusive ? "" : expected,&actual,validate)) {
        if (conflict) return obj({{"ok",false},{"conflict",true},{"currentSha256",actual}});
        throw runtime_error(error);
    }
    return written(file,bytes);
}
string reviewStem(const wstring& name) {
    wstring stem = name, result;
    if (lower(wideToUtf8(stem)).ends_with(".pdf")) stem.resize(stem.size()-4);
    // Windows ICU ships with Windows 10 1903+. Classify a Unicode scalar,
    // including supplementary letters and all three Number categories.
    using Category = int8_t (__cdecl *)(int32_t);
    static const auto category = [] {
        auto module = LoadLibraryExW(L"icu.dll",nullptr,LOAD_LIBRARY_SEARCH_SYSTEM32);
        Category fn = nullptr;
        if (module) {
            auto proc = GetProcAddress(module,"u_charType");
            memcpy(&fn,&proc,sizeof(fn));
        }
        return fn;
    }();
    for (size_t i=0, count=0; i<stem.size() && count<44; ++count) {
        auto start = i;
        int32_t cp = stem[i++];
        if (cp >= 0xd800 && cp <= 0xdbff && i<stem.size()) cp = 0x10000+((cp-0xd800)<<10)+(stem[i++]-0xdc00);
        auto type = category ? category(cp) : 0;
        WORD flags = 0;
        if (!category) GetStringTypeW(CT_CTYPE1,&stem[start],1,&flags);
        if ((type>=1 && type<=5) || (type>=9 && type<=11) || (flags & (C1_ALPHA|C1_DIGIT)) ||
            cp == ' ' || cp == '_' || cp == '-') result.append(stem,start,i-start);
        else result += L'_';
    }
    auto s = trim(wideToUtf8(result));
    return s.empty() ? "PDF" : s;
}

struct Watch {
    Handle dir, quit, done;
    OVERLAPPED op{};
    alignas(DWORD) BYTE buffer[32768]{};
    thread worker;
    bool arm() {
        op = {};
        op.hEvent = done.h;
        ResetEvent(done.h);
        return ReadDirectoryChangesW(dir.h,buffer,sizeof(buffer),TRUE,
            FILE_NOTIFY_CHANGE_FILE_NAME|FILE_NOTIFY_CHANGE_DIR_NAME|FILE_NOTIFY_CHANGE_SIZE|FILE_NOTIFY_CHANGE_LAST_WRITE,
            nullptr,&op,nullptr) != FALSE;
    }
    Watch(Path file, function<void(bool,bool)> notify)
        : dir(CreateFileW(file.parent_path().c_str(),FILE_LIST_DIRECTORY,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
                          nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OVERLAPPED,nullptr)),
          quit(CreateEventW(nullptr,TRUE,FALSE,nullptr)), done(CreateEventW(nullptr,TRUE,FALSE,nullptr)) {
        if (!quit.h || !done.h || dir.h == INVALID_HANDLE_VALUE || !arm()) throw runtime_error("cannot watch directory");
        worker = thread([this,file,notify] {
            Path target = file.filename(), aux = file.stem().wstring()+L".aux", cache = L".texline-cache";
            HANDLE events[] = {quit.h,done.h};
            bool changed = false, labels = false;
            ULONGLONG due = 0;
            for (;;) {
                auto now = GetTickCount64();
                DWORD wait = due ? (now >= due ? 0 : DWORD(due-now)) : INFINITE;
                auto ev = WaitForMultipleObjects(2,events,FALSE,wait);
                if (ev == WAIT_TIMEOUT) {
                    try { notify(changed,labels); } catch (...) {}
                    due = 0; changed = labels = false;
                    continue;
                }
                if (ev != WAIT_OBJECT_0+1) break;
                DWORD size = 0;
                if (!GetOverlappedResult(dir.h,&op,&size,FALSE)) return;
                bool fileEvent = !size, auxEvent = !size;
                for (DWORD off=0; off<size;) {
                    auto info = reinterpret_cast<FILE_NOTIFY_INFORMATION*>(buffer+off);
                    Path name(wstring(info->FileName,info->FileNameLength/sizeof(wchar_t)));
                    if (same(name,target)) fileEvent = true;
                    if (same(name,aux) || same(name,cache/aux) || same(name,cache)) auxEvent = true;
                    if (!info->NextEntryOffset) break;
                    off += info->NextEntryOffset;
                }
                changed |= fileEvent;
                labels |= auxEvent;
                if (fileEvent || auxEvent) due = GetTickCount64()+120;
                if (!arm()) return;
            }
            CancelIoEx(dir.h,&op);
            DWORD ignored;
            GetOverlappedResult(dir.h,&op,&ignored,TRUE);
        });
    }
    ~Watch() { SetEvent(quit.h); if (worker.joinable()) worker.join(); }
};

struct Peer {
    SOCKET fd;
    bool upgraded = false;
    mutex output;
    atomic<bool> web{false}, display{false}, finished{false};
    map<string,unique_ptr<Watch>> watches;
    string input;
    explicit Peer(SOCKET s) : fd(s) {}
    ~Peer() { if (fd!=INVALID_SOCKET) closesocket(fd); }
    bool receive() {
        char buf[32768];
        int n = recv(fd,buf,sizeof(buf),0);
        if (n <= 0) return false;
        input.append(buf,n);
        return true;
    }
    string take(size_t count) {
        while (input.size()<count) if (!receive()) throw runtime_error("disconnected");
        string bytes = input.substr(0,count);
        input.erase(0,count);
        return bytes;
    }
    bool writeAll(string_view data) {
        while (!data.empty()) {
            int n = send(fd,data.data(),int(min<size_t>(data.size(),65536)),0);
            if (n<=0) { shutdown(fd,SD_BOTH); return false; }
            data.remove_prefix(n);
        }
        return true;
    }
    void frame(int code, const string& data) {
        lock_guard lock(output);
        if (!web) return;
        string header(1,char(128|code));
        uint64_t len = data.size();
        int extra = len<126 ? 0 : len<=65535 ? 2 : 8;
        header += char(extra == 8 ? 127 : extra == 2 ? 126 : len);
        while (extra) header += char(len>>(8*--extra));
        if (writeAll(header)) writeAll(data);
        if (code == 8) web = false;
    }
    void closeCode(int code) { frame(8,string{char(code>>8),char(code)}); }
    void sendJson(const Json& j) {
        auto s = j.dump();
        frame(1,utf8(s) ? s : wideToUtf8(utf8ToWide(s)));
    }
    void emit(const string& event, const Json& data) { sendJson(obj({{"event",event},{"data",data}})); }
    void websocket(const function<void(const string&)>& dispatch) {
        string message;
        int kind = 0, fragments = 0;
        while (web) {
            string h = take(2);
            bool fin = h[0]&128;
            int code = h[0]&15, sizeCode = h[1]&127;
            if ((h[0]&112) || !(h[1]&128) || (code>2 && code<8) || code>10 ||
                (code>=8 && (!fin || sizeCode>125)) || (code<8 && ((code==0) != (kind!=0)))) return closeCode(1002);
            uint64_t n = sizeCode;
            if (sizeCode>=126) {
                auto length = take(sizeCode==126 ? 2 : 8);
                if (sizeCode==127 && (length[0]&128)) return closeCode(1002);
                n = 0;
                for (unsigned char c : length) n = (n<<8)|c;
                if (n<126 || (sizeCode==127 && n<=65535)) return closeCode(1002);
            }
            if (code<8 && (n>maxMessage-message.size() || ++fragments>4096)) return closeCode(1009);
            auto mask = take(4), data = take(size_t(n));
            for (size_t i=0;i<data.size();++i) data[i] ^= mask[i%4];
            if (code==8) {
                if (n==1) return closeCode(1002);
                if (n>=2) {
                    int status = (uint8_t(data[0])<<8)|uint8_t(data[1]);
                    if (status<1000 || status>=5000 || (status>=1016 && status<3000) ||
                        status==1004 || status==1005 || status==1006 || status==1015) return closeCode(1002);
                    if (!utf8(data.substr(2))) return closeCode(1007);
                }
                return frame(8,data);
            }
            if (code==9) { frame(10,data); continue; }
            if (code==10) continue;
            if (code) kind = code;
            message += data;
            if (!fin) continue;
            if (kind == 1) {
                if (!utf8(message)) return closeCode(1007);
                dispatch(message);
            }
            kind = fragments = 0; message.clear();
        }
    }
};
using Client = shared_ptr<Peer>;
string decode(string_view data, bool query) {
    string out;
    for (size_t i=0;i<data.size();++i) {
        if (query && data[i]=='+') out += ' ';
        else if (data[i]=='%') {
            if (i+2>=data.size()) throw runtime_error("bad encoding");
            unsigned value = 0;
            auto end = data.data()+i+3;
            if (from_chars(end-2,end,value,16).ptr != end) throw runtime_error("bad encoding");
            out += char(value); i += 2;
        } else out += data[i];
    }
    if (!utf8(out)) throw runtime_error("bad encoding");
    return out;
}
struct Request {
    string method, route;
    map<string,string> headers, query;
    explicit Request(Peer& peer) {
        auto& in = peer.input;
        size_t end;
        while ((end = in.find("\r\n\r\n")) == string::npos) {
            if (in.size()>32768 || !peer.receive()) throw runtime_error("bad header");
        }
        if (end>32768) throw runtime_error("header too large");
        istringstream lines(peer.take(end+4));
        string line, url, version;
        getline(lines,line);
        istringstream first(line);
        if (!(first>>method>>url>>version) || !url.starts_with('/') || version!="HTTP/1.1") throw runtime_error("bad request");
        size_t q = url.find('?');
        route = decode(url.substr(0,q),false);
        if (q!=string::npos) {
            istringstream fields(url.substr(q+1));
            while (getline(fields,line,'&')) {
                auto i = line.find('=');
                query.emplace(decode(line.substr(0,i),true),i==string::npos ? "" : decode(line.substr(i+1),true));
            }
        }
        while (getline(lines,line) && line!="\r") {
            auto pos = line.find(':');
            if (!line.ends_with('\r') || pos==string::npos || !pos || line.find('\0')!=string::npos) throw runtime_error("bad header");
            line.pop_back();
            auto key = lower(line.substr(0,pos));
            if (key.find_first_of(" \t\r")!=string::npos || !headers.emplace(key,trim(line.substr(pos+1))).second)
                throw runtime_error("bad header");
        }
        if (headers["host"].empty() || headers.count("transfer-encoding")) throw runtime_error("invalid request");
    }
    bool authorized(const string& token) {
        auto provided = query["token"];
        const auto& auth = headers["authorization"];
        if (provided.empty() && lower(auth.substr(0,7))=="bearer ") provided = trim(auth.substr(7));
        if (provided.size()!=token.size()) return false;
        volatile unsigned diff = 0;
        for (size_t i=0;i<token.size();++i) diff = diff | unsigned(provided[i]^token[i]);
        return !diff;
    }
};
string mime(const Path& file) {
    static const map<string,string> types{
        {".html","text/html; charset=utf-8"},{".js","application/javascript; charset=utf-8"},
        {".mjs","application/javascript; charset=utf-8"},{".css","text/css; charset=utf-8"},
        {".json","application/json; charset=utf-8"},{".svg","image/svg+xml"},{".png","image/png"},
        {".jpeg","image/jpeg"},{".jpg","image/jpeg"},{".webp","image/webp"},{".woff2","font/woff2"},
        {".woff","font/woff"},{".ttf","font/ttf"},{".pdf","application/pdf"}};
    auto it = types.find(ext(file));
    return it==types.end() ? "application/octet-stream" : it->second;
}
bool head(Peer& to, int code, uint64_t length, const string& type, const string& extra) {
    static const map<int,string> reason{{200,"OK"},{201,"Created"},{204,"No Content"},{206,"Partial Content"},
        {400,"Bad Request"},{401,"Unauthorized"},{403,"Forbidden"},{404,"Not Found"},{405,"Method Not Allowed"},
        {409,"Conflict"},{413,"Payload Too Large"},{415,"Unsupported Media Type"},{416,"Range Not Satisfiable"},{500,"Internal Server Error"}};
    return to.writeAll("HTTP/1.1 "+to_string(code)+" "+reason.at(code)+"\r\nConnection: close\r\n"
        "Referrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n"
        "Access-Control-Allow-Headers: Authorization, Content-Type, Range\r\n"
        "Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n"
        "Content-Type: "+type+"\r\n"+extra+"Content-Length: "+to_string(length)+"\r\n\r\n");
}
void reply(Peer& to, int code, const string& data = {}, const string& extra = {}) {
    if (head(to,code,data.size(),"application/json",extra)) to.writeAll(data);
}
uint64_t decimal(string_view s) {
    uint64_t value = 0;
    auto r = from_chars(s.data(),s.data()+s.size(),value);
    if (s.empty() || r.ec!=errc{} || r.ptr!=s.data()+s.size()) return UINT64_MAX;
    return value;
}
void streamFile(Peer& to, const Path& file, bool pdf, const string& range) {
    Handle f(CreateFileW(file.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,
                         OPEN_EXISTING,FILE_FLAG_SEQUENTIAL_SCAN,nullptr));
    LARGE_INTEGER length{};
    if (f.h == INVALID_HANDLE_VALUE || !GetFileSizeEx(f.h,&length)) return reply(to,404);
    // Allow hydration, but verify the opened object still matches the checked path.
    if (!same(resolvedHandle(f.h),file)) throw Denied();
    uint64_t total = length.QuadPart, start = 0, limit = total;
    string headers = pdf ? "Accept-Ranges: bytes\r\nCache-Control: no-store\r\n" : "";
    int status = 200;
    if (pdf && range.starts_with("bytes=") && range.find('-',6)!=string::npos &&
        range.find_first_not_of("0123456789-",6)==string::npos && count(range.begin(),range.end(),'-')==1) {
        auto dash = range.find('-');
        auto tail = range.substr(dash+1);
        if (dash==6) start = total-min(total,tail.empty()?uint64_t(0):decimal(tail));
        else {
            start = decimal(range.substr(6,dash-6));
            if (!tail.empty() && total) limit = min(total-1,decimal(tail))+1;
        }
        if (start>=limit) return reply(to,416,"","Content-Range: bytes */"+to_string(total)+"\r\n");
        status = 206;
        headers += "Content-Range: bytes "+to_string(start)+"-"+to_string(limit-1)+"/"+to_string(total)+"\r\n";
    }
    length.QuadPart = start;
    if (!SetFilePointerEx(f.h,length,nullptr,FILE_BEGIN)) return reply(to,500);
    if (!head(to,status,limit-start,mime(file),headers)) return;
    char buffer[65536];
    while (start<limit) {
        DWORD n = 0;
        if (!ReadFile(f.h,buffer,DWORD(min<uint64_t>(limit-start,sizeof(buffer))),&n,nullptr) || !n ||
            !to.writeAll(string_view(buffer,n))) break;
        start += n;
    }
}
} // namespace companion
using namespace companion;

struct NativeCompanionServer::State {
    Sink sink;
    Path root, initial, dist, stateDir, displayed;
    string token;
    struct WinsockLifetime {
        bool active = false;
        ~WinsockLifetime() { if (active) WSACleanup(); }
    } winsock;
    bool desktop = false, remember = false;
    SOCKET listener = INVALID_SOCKET;
    atomic<bool> stopping{false};
    thread acceptor, inverter;
    mutex clientsMutex, filesMutex, compileMutex, inverseMutex;
    condition_variable inverseReady;
    optional<Json> nextInverse;
    vector<Client> clients;
    weak_ptr<Peer> activeEditor, previewOwner, compileOwner;
    bool compiling = false;
    Json settings = obj({{"windowLayoutMode","single"},{"singleWindowPdfVisible",true}});
    TexToolchain tools;
    // Destroy compiler and preview workers before their callback targets.
    PreviewManager preview;
    CompileManager compiler;

    ~State() {
        stopping = true;
        if (listener!=INVALID_SOCKET) closesocket(listener);
        {
            lock_guard lock(clientsMutex);
            for (auto& c : clients) shutdown(c->fd,SD_BOTH);
        }
        {
            lock_guard lock(compileMutex);
            compiler.stopCompile();
            preview.cancel(true);
        }
        if (acceptor.joinable()) acceptor.join();
        { lock_guard lock(inverseMutex); nextInverse.reset(); }
        inverseReady.notify_one();
        if (inverter.joinable()) inverter.join();
        if (!token.empty()) SecureZeroMemory(token.data(),token.size());
    }
    Path path(const string& s, bool edit=false) const { return checked(root,s,edit); }
    Path valid(const Path& p, bool edit=false) const { return path(pathText(p),edit); }
    string start(const Options& o) {
        WSADATA data{};
        if (WSAStartup(MAKEWORD(2,2),&data)) return "network";
        winsock.active = true;
        sockaddr_in addr{};
        addr.sin_family = AF_INET; addr.sin_port = htons(o.port);
        if (!local(o.host,addr.sin_addr)) return "network";
        try {
            initial = rawPath(o.file);
            if (!initial.is_absolute() || (ext(initial)!=".tex" && ext(initial)!=".pdf") ||
                !fs::is_regular_file(initial) || isRedirectingReparsePointW(initial.wstring())) return "file";
        } catch (...) { return "file"; }
        try {
            root = real(initial.parent_path());
            if (root==root.root_path() || !same(root,initial.parent_path())) return "folder";
            initial = valid(initial);
            stateDir = valid(root/L".texline-companion");
        } catch (...) { return "folder"; }
        try {
            auto pref = valid(stateDir/L"settings.json");
            Json saved;
            if (fs::exists(pref) && parse(readBytes(pref),saved)) {
                for (auto& [k,v] : saved.obj) settings[k] = v;
            }
        } catch (...) {}
        if (!o.distDir.empty()) {
            auto p = rawPath(o.distDir);
            if (fs::is_directory(p) && same(p,real(p))) dist = p;
        }
        desktop = o.display; remember = o.remember;
        token = o.token ? *o.token : freshToken();
        if (token.size()!=32 || token.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")!=string::npos)
            return "failed";
        tools = discoverTexToolchain();
        for (auto file : {&tools.pdflatex,&tools.xelatex,&tools.lualatex,&tools.latexmk,&tools.synctex,&tools.bibtex,&tools.biber}) {
            if (!file->empty() && (!Path(*file).is_absolute() || inside(real(*file),root))) file->clear();
        }
        listener = socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
        if (listener!=INVALID_SOCKET) SetHandleInformation(reinterpret_cast<HANDLE>(listener),HANDLE_FLAG_INHERIT,0);
        BOOL exclusive = TRUE;
        if (listener==INVALID_SOCKET || setsockopt(listener,SOL_SOCKET,SO_EXCLUSIVEADDRUSE,
            reinterpret_cast<const char*>(&exclusive),sizeof(exclusive))) return "failed";
        if (::bind(listener,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))) {
            int error = WSAGetLastError();
            return error==WSAEADDRINUSE || error==WSAEACCES ? "port" : "network";
        }
        int n = sizeof(addr);
        if (listen(listener,SOMAXCONN) || getsockname(listener,reinterpret_cast<sockaddr*>(&addr),&n)) return "failed";
        int port = ntohs(addr.sin_port);
        if (desktop) inverter = thread(&State::inverseLoop,this);
        sink(obj({{"event","ready"},{"port",port},{"uri","texline://pair?host="+o.host+"&port="+to_string(port)+"&token="+token+"&tls=0"}}));
        acceptor = thread(&State::acceptLoop,this);
        return {};
    }
    void connections() {
        int count = 0;
        for (auto& p : clients) if (p->web) ++count;
        sink(obj({{"event","clients"},{"count",count}}));
    }
    void acceptLoop() {
        // Only this thread owns worker handles. stop() interrupts their I/O
        // via the registry, and waits for the acceptor to reap every worker.
        vector<pair<Client,thread>> workers;
        workers.reserve(64);
        while (!stopping) {
            SOCKET s = accept(listener,nullptr,nullptr);
            if (s==INVALID_SOCKET) {
                if (WSAGetLastError()==WSAECONNRESET) continue;
                if (!stopping) sink(obj({{"event","error"},{"code","network"}}));
                break;
            }
            for (auto it=workers.begin(); it!=workers.end();) {
                if (!it->first->finished) { ++it; continue; }
                it->second.join();
                it = workers.erase(it);
            }
            if (workers.size()>=64 || stopping) { closesocket(s); continue; }
            SetHandleInformation(reinterpret_cast<HANDLE>(s),HANDLE_FLAG_INHERIT,0);
            auto peer = make_shared<Peer>(s);
            DWORD timeout = 15000;
            setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<char*>(&timeout),sizeof(timeout));
            setsockopt(s,SOL_SOCKET,SO_SNDTIMEO,reinterpret_cast<char*>(&timeout),sizeof(timeout));
            BOOL noDelay = TRUE;
            setsockopt(s,IPPROTO_TCP,TCP_NODELAY,reinterpret_cast<char*>(&noDelay),sizeof(noDelay));
            lock_guard lock(clientsMutex);
            if (stopping) break;
            clients.push_back(peer);
            try {
                workers.emplace_back(peer,thread([this,peer] {
                    try { serve(peer); } catch (...) {}
                    shutdown(peer->fd,SD_BOTH);
                    peer->web = false;
                    peer->watches.clear();
                    {
                        lock_guard compileLock(compileMutex);
                        if (previewOwner.lock()==peer) { preview.cancel(true); previewOwner.reset(); }
                        if (compileOwner.lock()==peer) compiler.stopCompile();
                    }
                    {
                        lock_guard registry(clientsMutex);
                        if (activeEditor.lock()==peer) activeEditor.reset();
                        clients.erase(remove(clients.begin(),clients.end(),peer),clients.end());
                        if (!stopping && peer->upgraded) connections();
                    }
                    {
                        lock_guard lockOutput(peer->output);
                        closesocket(peer->fd);
                        peer->fd = INVALID_SOCKET;
                    }
                    peer->finished = true;
                }));
            } catch (...) { clients.pop_back(); }
        }
        for (auto& entry : workers) entry.second.join();
    }
    vector<Client> peers() {
        lock_guard lock(clientsMutex);
        return clients;
    }
    int displays(const Client& sender, const string& event, Json data) {
        int n = 0;
        for (auto& p : peers()) if (p!=sender && p->web && p->display) { p->emit(event,data); ++n; }
        if (desktop && !stopping) {
            data["event"] = event; sink(std::move(data)); ++n;
        }
        return n;
    }
    void present(const Client& sender, const Path& file, bool force) {
        if (ext(file)!=".pdf" || !fs::is_regular_file(valid(file))) throw runtime_error("missing PDF");
        {
            lock_guard lock(clientsMutex);
            if (!sender->web || (!force && displayed==file && activeEditor.lock()==sender)) return;
            displayed = file; activeEditor = sender;
        }
        displays(sender,"pdf.load",obj({{"pdfPath",pathText(file)},{"title",pathText(file.filename())}}));
    }
    void review(Peer& peer, Request& r, bool inbox) {
        auto& h = r.headers;
        if (r.method!="POST") return reply(peer,405);
        if (!r.authorized(token)) return reply(peer,401);
        if (h["content-type"]!="application/pdf") return reply(peer,415);
        auto length = decimal(h["content-length"]);
        if (!length || length>maxReview) return reply(peer,413);
        if (!digest(h["x-texline-source"])) return reply(peer,400);
        Path source;
        if (!inbox || r.query.count("path")) {
            source = path(r.query["path"],true);
            if (ext(source)!=".pdf") return reply(peer,403);
        }
        auto label = utf8ToWide(r.query["name"]);
        if (inbox && (!digest(h["x-texline-content"]) || label.empty() || label.size()>160 ||
            any_of(label.begin(),label.end(),[](wchar_t c){return c<32 || c==L'/' || c==L'\\';}))) return reply(peer,400);
        if (lower(h["expect"])=="100-continue") peer.writeAll("HTTP/1.1 100 Continue\r\n\r\n");
        auto bytes = peer.take(length);
        if (!bytes.starts_with("%PDF-") || bytes.find("%%EOF",length>1024 ? length-1024 : 0)==string::npos) return reply(peer,400);
        string hash = sha256Hex(bytes);
        if (h.count("x-texline-content") && hash!=h["x-texline-content"]) return reply(peer,400);
        lock_guard lock(filesMutex);
        if (!source.empty() && (!fs::is_regular_file(valid(source,true)) || fs::file_size(source)>maxReview ||
            sha256Hex(readBytes(source,maxReview))!=h["x-texline-source"])) return reply(peer,409);
        auto dir = source.parent_path();
        if (dir.filename()==L".texline-cache") dir = dir.parent_path();
        string name;
        if (inbox) {
            dir = valid(root/L"TeXline Reviews",true);
            if (fs::exists(dir) && !fs::is_directory(dir)) return reply(peer,403);
            name = reviewStem(label)+"-review-"+hash.substr(0,20)+".pdf";
        } else name = pathText(source.stem())+"-review-"+uuid().substr(0,8)+".pdf";
        auto dest = dir/utf8ToWide(name);
        bool existing = inbox && GetFileAttributesW(dest.c_str())!=INVALID_FILE_ATTRIBUTES;
        if (existing) {
            if (isRedirectingReparsePointW(dest.wstring()) || !fs::is_regular_file(valid(dest,true)) ||
                fs::file_size(dest)!=length || sha256Hex(readBytes(dest,maxReview))!=hash) return reply(peer,409);
        } else if (!flag(atomicWrite(root,dest,bytes,"__ABSENT__"),"ok")) return reply(peer,409);
        reply(peer,existing?200:201,obj({{"name",name},{"sha256",hash}}).dump(),"Cache-Control: no-store\r\n");
        if (!existing) sink(obj({{"event","review"},{"name",name},{"inbox",inbox}}));
    }
    void serve(const Client& c) {
        auto& peer = *c;
        try {
            Request r(peer);
            auto& h = r.headers;
            if (r.method=="OPTIONS") return reply(peer,204);
            if (h.count("upgrade") || r.route=="/ws") {
                if (h.count("origin") && h["origin"]!="http://"+h["host"] && h["origin"]!="https://"+h["host"]) return reply(peer,403);
                if (r.route!="/ws") return reply(peer,404);
                if (!r.authorized(token)) return reply(peer,401);
                auto key = h["sec-websocket-key"];
                if (r.method!="GET" || lower(h["upgrade"])!="websocket" || h["sec-websocket-version"]!="13" ||
                    !validUpgrade(h["connection"],key)) return reply(peer,400);
                DWORD timeout = 0;
                setsockopt(peer.fd,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<char*>(&timeout),sizeof(timeout));
                if (!peer.writeAll("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+
                                   acceptKey(key)+"\r\n\r\n")) return;
                {
                    lock_guard lock(clientsMutex);
                    peer.web = peer.upgraded = true;
                    connections();
                }
                return peer.websocket([&](const string& message){ dispatch(c,message); });
            }
            if (r.route=="/api/health") return reply(peer,200,R"({"ok":true,"version":")" TEXLINE_VERSION_STR R"(","platform":"win32"})");
            if (r.route=="/api/review" || r.route=="/api/review/inbox") return review(peer,r,r.route.ends_with("/inbox"));
            if (r.route=="/api/pdf") {
                if (!r.authorized(token)) return reply(peer,401,R"({"error":"unauthorized"})");
                auto file = path(r.query["path"]);
                if (ext(file)!=".pdf" || !fs::is_regular_file(file)) return reply(peer,404,R"({"error":"pdf not found"})");
                return streamFile(peer,file,true,h["range"]);
            }
            if (!dist.empty()) {
                auto file = checked(dist,r.route=="/" ? "index.html" : r.route.substr(1));
                if (fs::is_regular_file(file)) return streamFile(peer,file,false,"");
            }
            reply(peer,404);
        } catch (const Denied&) { if (!peer.upgraded) reply(peer,403,R"({"error":"path outside workspace root"})"); }
          catch (const fs::filesystem_error&) { if (!peer.upgraded) reply(peer,500); }
          catch (...) { if (!peer.upgraded) reply(peer,400); }
    }

    Json environment(bool diagnose) {
        Json flags = obj(), list = Json::array();
        for (auto& [name,file] : map<string,wstring>{{"pdflatex",tools.pdflatex},{"xelatex",tools.xelatex},
            {"lualatex",tools.lualatex},{"latexmk",tools.latexmk},{"synctex",tools.synctex},{"bibtex",tools.bibtex},{"biber",tools.biber}}) {
            if (name!="bibtex" && name!="biber") flags[name] = !file.empty();
            list.push(obj({{"name",name},{"path",wideToUtf8(file)},{"found",!file.empty()},{"version",""}}));
        }
        if (!diagnose) return flags;
        return obj({{"ok",true},{"platform","win32"},{"workspaceRoot",pathText(root)},{"texTools",flags},{"tools",list}});
    }
    Json project(const string& method, const Json& p) {
        auto dir = path(str(p,"docDir",str(p,"rootDir",str(p,"dir",pathText(root)))));
        if (method=="project.readLocalSnippets") {
            auto file = valid(dir/L".texline-snippets.json");
            if (!fs::exists(file)) return obj({{"ok",true},{"exists",false},{"content",""}});
            if (!fs::is_regular_file(file) || fs::file_size(file)>524288) return obj({{"ok",false},{"exists",true}});
            auto bytes = readBytes(file,524288);
            if (!utf8(bytes)) throw runtime_error("invalid UTF-8");
            return obj({{"ok",true},{"exists",true},{"content",bytes.starts_with(bom)?bytes.substr(3):bytes}});
        }
        bool figures = method=="project.listFigures";
        set<string> types{".png",".jpg",".jpeg",".pdf",".eps",".svg",".webp"};
        set<string> ignored{".git",".texline-cache",".texline-companion"};
        if (!figures) { ignored.insert("node_modules"); ignored.insert(".DS_Store"); }
        size_t limit = figures?250:500;
        int depthLimit = figures?5:clamp(number(p,"maxDepth",4),1,6);
        Json list = Json::array();
        function<void(Path,string,int)> walk = [&](Path folder,string prefix,int depth) {
            vector<Path> entries;
            for (auto& item : fs::directory_iterator(valid(folder))) entries.push_back(item.path());
            sort(entries.begin(),entries.end());
            for (auto& file : entries) {
                if (list.arr.size()>=limit) break;
                auto name = pathText(file.filename()), rel = prefix+name;
                if (ignored.count(name) || isRedirectingReparsePointW(file.wstring())) continue;
                bool isDir = fs::is_directory(file);
                if (!figures) list.push(obj({{"name",name},{"relPath",rel},{"fullPath",pathText(file)},{"isDir",isDir},{"depth",depth}}));
                else if (!isDir && types.count(ext(file))) list.push(rel);
                if (isDir && depth<depthLimit) walk(file,rel+"/",depth+1);
            }
        };
        walk(dir,"",0);
        return figures ? obj({{"ok",true},{"files",list}}) : list;
    }
    Json files(const string& method, const Json& p, const Client& c) {
        lock_guard lock(filesMutex);
        if (method=="app.init") {
            c->display = flag(p,"display");
            bool direct = ext(initial)==".pdf";
            Path candidate = initial;
            candidate.replace_extension(L".pdf");
            if (direct) candidate = initial;
            if (c->display) {
                lock_guard registry(clientsMutex);
                if (!displayed.empty()) candidate = displayed;
            }
            bool ready = (c->display || direct) && fs::is_regular_file(valid(candidate));
            settings["windowLayoutMode"] = "single";
            return obj({{"version",TEXLINE_VERSION_STR},{"role",c->display?"pdf":"editor"},{"workspaceRoot",pathText(root)},
                {"initialFile",direct?"":pathText(initial)},{"rememberPairing",remember},{"maximized",true},{"fullscreen",false},
                {"activePdfPath",ready?pathText(candidate):""},{"activePdfTitle",ready?pathText(candidate.filename()):"PDF"},
                {"dpiScale",2},{"allowCapture",false},{"verifyDir",""},{"texTools",environment(false)},{"settings",settings}});
        }
        if (method=="settings.save") {
            Json next = settings;
            const Json* patch = &p;
            for (auto key : {"__patch","patch","settings"}) if (p.get(key)) { patch = p.get(key); break; }
            for (auto& [k,v] : patch->obj) next[k] = v;
            next["windowLayoutMode"] = "single";
            atomicWrite(root,stateDir/L"settings.json",next.dump());
            settings = next;
            for (auto& peer : peers()) if (peer->web) peer->emit("settings.updated",settings);
            return ok();
        }
        if (method=="file.statMany") {
            const auto& paths = field(p,"paths").arr;
            if (paths.size()>96) throw runtime_error("invalid file metadata request");
            Json result = Json::array();
            for (auto& name : paths) {
                try { result.push(metadata(path(name.str))); }
                catch (...) { result.push(obj({{"exists",false}})); }
            }
            return result;
        }
        if (method=="file.stat") return metadata(path(str(p,"path")));
        if (method=="file.read") {
            auto file = path(str(p,"path"));
            auto bytes = readBytes(file);
            if (!utf8(bytes)) throw runtime_error("invalid UTF-8");
            auto result = written(file,bytes);
            result["hasBom"] = bytes.starts_with(bom);
            result["content"] = bytes.starts_with(bom)?bytes.substr(3):bytes;
            file.replace_extension(L".pdf");
            result["existingPdf"] = "";
            try { if (fs::is_regular_file(valid(file))) result["existingPdf"] = pathText(file); } catch (...) {}
            return result;
        }
        if (method=="file.write" || method=="file.create") {
            auto file = path(str(p,"path"),true);
            if (method=="file.create") {
                if (fs::exists(file)) return obj({{"ok",false},{"error","already exists"}});
                if (flag(p,"isDir")) {
                    fs::create_directories(file);
                    return obj({{"ok",true},{"path",pathText(file)}});
                }
                return atomicWrite(root,file,str(p,"content"),"__ABSENT__");
            }
            if (field(p,"content").type!=Json::String) throw runtime_error("missing content");
            auto expected = str(p,"expectedSha256",ext(file)==".tex"?"__ABSENT__":"");
            return atomicWrite(root,file,(flag(p,"preserveBom",flag(p,"hasBom"))?bom:"")+str(p,"content"),expected);
        }
        if (method=="file.copy" || method=="file.renameMove") {
            bool copy = method=="file.copy";
            auto src = path(copy?str(p,"srcPath",str(p,"src",str(p,"from"))):str(p,"from",str(p,"oldPath")),true);
            auto dst = path(copy?str(p,"dstPath",str(p,"dst",str(p,"to"))):str(p,"to",str(p,"newPath")),true);
            if (fs::exists(dst)) return obj({{"ok",false},{"error","destination exists"}});
            fs::create_directories(dst.parent_path());
            if (copy ? !CopyFileW(src.c_str(),dst.c_str(),TRUE) : !MoveFileW(src.c_str(),dst.c_str()))
                throw runtime_error("cannot copy or move file");
            return obj({{"ok",true},{"path",pathText(dst)}});
        }
        if (method=="file.delete") {
            auto file = path(str(p,"path"),true);
            if (!fs::is_regular_file(file)) return obj({{"ok",false},{"error","only individual files can be removed"}});
            auto archive = valid(stateDir/L"trash"/uuid()/file.filename(),true);
            fs::create_directories(archive.parent_path());
            if (!MoveFileW(file.c_str(),archive.c_str())) throw runtime_error("cannot archive file");
            return obj({{"ok",true},{"trashed",true},{"archivedPath",pathText(archive)}});
        }
        if (method=="file.isDropboxPath") return obj({{"isDropbox",false},{"isSync",false},{"provider",""},{"rootDir",""}});
        if (method=="file.listConflictCopies") return obj({{"ok",true},{"files",Json::array()}});
        if (method=="project.listFiles" || method=="project.listFigures" || method=="project.readLocalSnippets") return project(method,p);
        if (method=="store.readJson" || method=="store.writeJson") {
            auto key = str(p,"key");
            auto rel = p.get("relPath") ? str(p,"relPath") : key.empty() ? "" : key+".json";
            if (!rel.ends_with(".json") || rel.starts_with('/') || rel.find("//")!=string::npos ||
                rel.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_./-")!=string::npos)
                throw runtime_error("invalid store path");
            for (const auto& part : Path(rel)) if (part.native().find_first_not_of(L'.')==wstring::npos) throw runtime_error("invalid store path");
            auto file = valid(stateDir/L"store"/rel,true);
            if (method=="store.readJson") {
                if (!fs::exists(file)) return obj({{"ok",true},{"exists",false},{"status","missing"},{"data",nullptr}});
                auto bytes = readBytes(file);
                Json data;
                if (!parse(bytes,data)) return obj({{"ok",false},{"exists",true},{"status","parse_error"},{"data",nullptr}});
                return obj({{"ok",true},{"exists",true},{"status","ok"},{"sha256",sha256Hex(bytes)},{"data",data}});
            }
            auto& data = field(p,"data").type==Json::Null ? field(p,"value") : field(p,"data");
            auto res = atomicWrite(root,file,data.type==Json::Null?"{}":data.dump(),str(p,"expectedSha256"));
            if (flag(res,"conflict")) throw runtime_error("store revision conflict");
            return res;
        }
        throw runtime_error("Unsupported companion RPC: "+method);
    }

    Json aux(const Json& p) {
        auto src = str(p,"rootPath"), pdf = str(p,"pdfPath"), dir = str(p,"docDir");
        if (src.empty() && pdf.empty()) return obj({{"ok",false},{"auxDir",""},{"auxTexts",Json::array()}});
        auto ref = path(src.empty()?pdf:src,true);
        auto name = ref.stem().wstring()+L".aux";
        vector<Path> candidates;
        if (!pdf.empty()) candidates.push_back(path(pdf,true).parent_path()/name);
        auto add = [&](const Path& folder) {
            candidates.push_back(folder/L".texline-cache"/name);
            candidates.push_back(folder/name);
        };
        if (!dir.empty()) add(path(dir));
        if (!src.empty()) add(ref.parent_path());
        Path newest;
        auto stamp = fs::file_time_type::min();
        for (auto& item : candidates) {
            try {
                if (!fs::is_regular_file(valid(item))) continue;
                auto mtime = fs::last_write_time(item);
                if (mtime>=stamp) { newest = item; stamp = mtime; }
            } catch (...) {}
        }
        auto folder = newest.parent_path();
        Json texts = Json::array();
        set<Path> seen;
        size_t remaining = 2*1024*1024;
        // The remote reader checks every included aux against its own
        // directory, including intermediate junctions and missing parents.
        function<void(Path,int)> load = [&](Path file,int depth) {
            if (depth>3 || seen.size()>=24 || !remaining || ext(file)!=".aux") return;
            try {
                file = checked(folder,pathText(file),true);
                if (!seen.insert(file).second || !fs::is_regular_file(file)) return;
                auto bytes = readBytes(file,remaining);
                remaining -= bytes.size();
                texts.push(utf8(bytes)?bytes:wideToUtf8(utf8ToWide(bytes)));
                for (size_t pos=0; (pos=bytes.find("\\@input{",pos))!=string::npos;) {
                    auto end = bytes.find('}',pos+8);
                    if (end==string::npos) break;
                    auto rel = trim(bytes.substr(pos+8,end-pos-8));
                    pos = end+1;
                    if (rel.empty() || rel.find("..")!=string::npos) continue;
                    try {
                        auto child = rawPath(rel);
                        if (child.is_relative()) load(folder/child,depth+1);
                    } catch (const Denied&) {}
                }
            } catch (...) {}
        };
        if (!newest.empty()) load(newest,0);
        return obj({{"ok",!texts.arr.empty()},{"auxDir",pathText(folder)},{"auxTexts",texts}});
    }
    Json watch(const Client& c, const string& method, const Json& p) {
        c->watches.erase(method);
        if (str(p,"path").empty()) return ok();
        auto file = path(str(p,"path"),true);
        bool pdf = method=="pdf.watch";
        Json args = obj({{"rootPath",pdf?"":pathText(file)},{"pdfPath",pdf?pathText(file):""},{"docDir",pathText(file.parent_path())}});
        auto last = sha256Hex(field(aux(args),"auxTexts").dump());
        c->watches[method] = make_unique<Watch>(file,[this,peer=c.get(),pdf,args,file,last](bool changed,bool labels) mutable {
            if (stopping || !peer->web) return;
            if (changed) peer->emit(pdf?"pdf.externalChanged":"file.externalChanged",obj({{"path",pathText(file)}}));
            if (!peer->display && (labels || (changed && pdf))) {
                auto result = aux(args);
                auto hash = sha256Hex(result["auxTexts"].dump());
                if (flag(result,"ok") && hash!=last) {
                    last = hash;
                    result["rootPath"] = field(args,"rootPath"); result["pdfPath"] = field(args,"pdfPath");
                    peer->emit("tex.auxUpdated",result);
                }
            }
        });
        return ok();
    }
    Json sync(const Json& p, bool forward) {
        auto pdf = path(str(p,"pdfPath"),true);
        if (ext(pdf)!=".pdf") throw Denied();
        auto dir = pdf.parent_path();
        if (dir.filename()==L".texline-cache" && !same(dir,root)) dir = dir.parent_path();
        if (!str(p,"fallbackDocDir").empty()) dir = path(str(p,"fallbackDocDir"));
        auto file = forward ? path(str(p,"texPath",str(p,"file")),true) : pdf;
        for (auto& d : {dir,dir/L".texline-cache",pdf.parent_path(),pdf.parent_path()/L".texline-cache",file.parent_path()/L".texline-cache"}) {
            valid(d/(pdf.stem().wstring()+L".synctex.gz"));
            valid(d/(pdf.stem().wstring()+L".synctex"));
        }
        if (forward) {
            return runSynctexForward(tools,file.wstring(),max(1,number(p,"line")),max(0,number(p,"col")),pdf.wstring());
        }
        auto x = field(p,"x").num, y = field(p,"y").num;
        if (!isfinite(x) || !isfinite(y) || abs(x)>INT_MAX/100 || abs(y)>INT_MAX/100) throw runtime_error("invalid position");
        auto result = runSynctexInverse(tools,pdf.wstring(),max(1,number(p,"page")),x,y,dir.wstring());
        if (flag(result,"ok")) result["file"] = pathText(path(str(result,"file"),true));
        return result;
    }
    void inverseLoop() {
        for (;;) {
            Json request;
            {
                unique_lock lock(inverseMutex);
                inverseReady.wait(lock,[&]{return stopping || nextInverse.has_value();});
                if (stopping) return;
                request = std::move(*nextInverse); nextInverse.reset();
            }
            try {
                auto owner = [&]() -> Client {
                    lock_guard lock(clientsMutex);
                    return pathText(displayed)==str(request,"pdfPath") ? activeEditor.lock() : nullptr;
                };
                auto peer = owner();
                if (peer) {
                    auto result = sync(request,false);
                    if (flag(result,"ok") && peer==owner() && peer->web) { peer->emit("editor.inverseSync",result); continue; }
                }
            } catch (...) {}
            sink(obj({{"event","miss"}}));
        }
    }

    Path verifyCache(const Path& dir) const {
        auto cache = valid(dir/L".texline-cache",true);
        if (fs::exists(cache)) {
            for (auto& item : fs::recursive_directory_iterator(cache)) {
                auto attrs = GetFileAttributesW(item.path().c_str());
                if (isRedirectingReparsePointAttrW(item.path().wstring(),attrs)) throw Denied();
            }
        }
        return cache;
    }
    Path texRoot(const Json& p) {
        auto file = path(str(p,"filePath",str(p,"rootPath",str(p,"path"))),true);
        if (ext(file)!=".tex" || file.filename().native().starts_with(L'-') || !fs::is_regular_file(file))
            throw runtime_error("invalid TeX file");
        if (!str(p,"projectDir").empty() && !inside(file,path(str(p,"projectDir"))))
            throw runtime_error("profile root escapes project directory");
        verifyCache(file.parent_path());
        for (auto suffix : {L".pdf",L".synctex.gz"}) valid(file.parent_path()/(file.stem().wstring()+suffix),true);
        return file;
    }
    string engineFor(const Path& file, const Json& p) {
        auto engine = str(p,"engine","auto");
        if (engine=="auto") {
            auto source = readBytes(file);
            for (auto term : {"luatex","luacode","directlua","lualatex"}) if (source.find(term)!=string::npos) return "lualatex";
            for (auto term : {"ctex","xeCJK","fontspec"}) if (source.find(term)!=string::npos) return "xelatex";
            return "pdflatex";
        }
        if (engine!="pdflatex" && engine!="xelatex" && engine!="lualatex" && engine!="latexmk") throw runtime_error("unsupported TeX engine");
        return engine;
    }
    void complete(const Client& c, const Json& id, const CompileResult& r) {
        Json diagnostics = Json::array();
        for (auto& d : r.diagnostics) diagnostics.push(obj({{"file",d.file},{"line",d.line},{"severity",d.severity},{"message",d.message}}));
        auto result = obj({{"ok",r.ok},{"cancelled",r.cancelled},{"exitCode",r.exitCode},{"durationMs",r.durationMs},
            {"engine",r.engine},{"rootPath",r.rootPath},{"pdfPath",r.pdfPath},{"localPdfPath",r.localPdfPath},{"syncPdfPath",r.syncPdfPath},
            {"cacheDir",r.cacheDir},{"wroteBack",r.wroteBack},{"log",r.log},{"diagnostics",diagnostics},{"passes",r.passes},{"bibTool",r.bibTool}});
        if (r.ok) {
            try { present(c,path(r.pdfPath,true),true); } catch (...) { result["ok"] = false; }
        }
        auto idle = obj({{"compiling",false}});
        c->emit("compile.state",idle);
        displays(c,"compile.state",idle);
        c->emit("compile.done",result);
        if (r.ok) {
            try {
                auto data = aux(obj({{"rootPath",r.rootPath},{"pdfPath",r.pdfPath},{"docDir",pathText(path(r.rootPath).parent_path())}}));
                data["rootPath"] = r.rootPath; data["pdfPath"] = r.pdfPath;
                if (flag(data,"ok")) for (auto& peer : peers()) if (peer->web && !peer->display) peer->emit("tex.auxUpdated",data);
            } catch (...) {}
        }
        {
            lock_guard lock(compileMutex);
            compiling = false; compileOwner.reset();
        }
        result["started"] = true;
        c->sendJson(obj({{"id",id},{"result",result}}));
    }
    bool compile(const Client& c, const Json& p, const Json& id) {
        lock_guard lock(compileMutex);
        if (compiling || stopping) return false;
        auto file = texRoot(p);
        auto engine = engineFor(file,p);
        preview.cancel(true); previewOwner.reset();
        auto phase = [this,c,file](const CompilePhaseEvent& ev) {
            Json d = obj({{"compiling",true},{"phase",ev.phase},{"rawPhase",ev.rawPhase},{"tool",ev.tool},
                          {"pass",ev.pass},{"engine",ev.engine},{"rootPath",pathText(file)}});
            auto state = d;
            state["phase"] = ev.rawPhase; state["stage"] = ev.phase;
            c->emit("compile.state",state); displays(c,"compile.state",state);
            c->emit("compile.phase",d); displays(c,"compile.phase",d);
        };
        compiling = compiler.startCompile(tools,file.wstring(),engine,flag(p,"writeBack",!flag(p,"isolateCache")),L"",false,
            flag(p,"includeSynctex",true),
            [c](const string& chunk){c->emit("compile.log",obj({{"chunk",chunk}}));},
            [this,c,id](const CompileResult& r){complete(c,id,r);},phase,nullptr,true,
            utf8ToWide(str(p,"approvedWorkspaceDir")));
        if (compiling) compileOwner = c;
        return compiling;
    }
    Json controlTex(const Client& c, const string& method, const Json& p) {
        lock_guard lock(compileMutex);
        if (stopping) return ok(false);
        if (method=="tex.stop") {
            if (compileOwner.lock()!=c) return ok(false);
            compiler.stopCompile(); return ok();
        }
        if (method=="tex.cleanCache") {
            if (compiling) return obj({{"ok",false},{"error","compile in progress"}});
            auto dir = str(p,"docDir").empty() ? path(str(p,"rootPath",str(p,"path")),true).parent_path() : path(str(p,"docDir"));
            preview.cancel(true); previewOwner.reset();
            lock_guard writes(filesMutex);
            BuildLease cleanup((dir/L".texline-cache").wstring());
            if (!cleanup) return obj({{"ok",false},{"error","Build or cache cleanup in progress"}});
            auto cache = verifyCache(dir);
            fs::remove_all(cache);
            Json removed = Json::array(); removed.push(pathText(cache));
            return obj({{"ok",true},{"removed",removed}});
        }
        if (method=="tex.preview.prepare" || method=="tex.preview.request") {
            for (auto key : {"generation","revision"}) {
                if (method=="tex.preview.prepare" && string_view(key)=="revision") continue;
                auto& value = field(p,key);
                if (value.type!=Json::Number || value.num!=number(p,key)) return ok(false);
            }
        }
        if (method=="tex.preview.prepare") {
            if (compiling || c->display || (!previewOwner.expired() && previewOwner.lock()!=c)) return ok(false);
            auto file = texRoot(p);
            auto params = p; params["engine"] = engineFor(file,p);
            auto info = preview.prepare(tools,file.wstring(),L"",false,params,
                [peer=weak_ptr<Peer>(c)](const string& event,const Json& data){ if (auto target=peer.lock()) target->emit(event,data); });
            if (flag(info,"ok")) {
                previewOwner = c;
                info["generation"] = field(p,"generation");
                c->emit("tex.preview.ready",info);
            }
            return info;
        }
        if (method=="tex.preview.request") return previewOwner.lock()==c && !compiling ? preview.request(p) : ok(false);
        if (method=="tex.preview.cancel" || method=="tex.preview.release") {
            if (previewOwner.lock()==c) {
                preview.cancel(method.ends_with("release"));
                if (method.ends_with("release")) previewOwner.reset();
            }
            return ok();
        }
        throw runtime_error("Unsupported companion RPC: "+method);
    }
    Json rpc(const Client& c, const string& method, const Json& p) {
        if (method=="file.watch" || method=="pdf.watch") return watch(c,method,p);
        if (method=="tex.diagnoseEnv") return environment(true);
        if (method=="tex.readAuxLabels") return aux(p);
        if (method.starts_with("tex.")) return controlTex(c,method,p);
        if (method=="synctex.forward" || method=="synctex.inverse") return sync(p,method=="synctex.forward");
        if (method=="git.run") return obj({{"ok",false},{"exitCode",1},{"stdout",""},{"stderr","Remote Git is disabled"}});
        if (method=="display.present" || method=="display.forward") {
            bool show = method=="display.present";
            present(c,path(str(p,"path"),true),show);
            if (show) {
                int n = desktop ? 1 : 0;
                for (auto& peer : peers()) if (peer->web && peer->display) ++n;
                return obj({{"ok",true},{"displays",n}});
            }
            Json pos = obj({{"page",number(p,"page")}});
            if (number(p,"page")<=0 || field(p,"page").num!=number(p,"page")) throw runtime_error("invalid page");
            if (field(p,"x").type!=Json::Number || field(p,"y").type!=Json::Number) throw runtime_error("invalid position");
            for (auto key : {"x","y","w","h"}) {
                auto value = field(p,key).asNumber();
                if (!isfinite(value)) throw runtime_error("invalid position");
                pos[key] = value;
            }
            return obj({{"delivered",displays(c,"pdf.highlightSync",pos)}});
        }
        if (method.starts_with("window.")) {
            static const map<string,string> events{{"window.pdfForwardSync","pdf.highlightSync"},{"window.editorInverseSync","editor.inverseSync"},
                {"window.editorPointToCite","editor.pointToCite"},{"window.pdfCiteResult","pdf.citeResult"},
                {"window.notifyPdfStale","pdf.stale"},{"window.pdfReportState","pdf.stateChanged"}};
            Client target = c;
            if (method=="window.editorInverseSync" && c->display) {
                if (!str(p,"file").empty()) path(str(p,"file"));
                lock_guard lock(clientsMutex);
                if (auto editor = activeEditor.lock()) target = editor;
            }
            if (events.count(method)) target->emit(events.at(method),p);
            return ok();
        }
        return files(method,p,c);
    }
    void dispatch(const Client& c, const string& message) {
        Json request;
        if (stopping || !parse(message,request) || field(request,"id").type!=Json::Number || field(request,"method").type!=Json::String) return;
        auto id = field(request,"id");
        auto method = str(request,"method");
        const auto& p = field(request,"params");
        try {
            if (method=="tex.compile") {
                if (compile(c,p,id)) return;
                c->sendJson(obj({{"id",id},{"result",obj({{"started",false}})}}));
            } else c->sendJson(obj({{"id",id},{"result",rpc(c,method,p)}}));
        } catch (const fs::filesystem_error&) { c->sendJson(obj({{"id",id},{"error","file operation failed"}})); }
          catch (const exception& e) { c->sendJson(obj({{"id",id},{"error",e.what()}})); }
    }
};

NativeCompanionServer::NativeCompanionServer() = default;
NativeCompanionServer::~NativeCompanionServer() = default;
string NativeCompanionServer::start(const Options& options, Sink callback) {
    stop();
    try {
        auto session = make_unique<State>();
        session->sink = std::move(callback);
        auto error = session->start(options);
        if (error.empty()) state = std::move(session);
        return error;
    } catch (...) { return "failed"; }
}
void NativeCompanionServer::pdfClosed() {
    if (!state) return;
    lock_guard lock(state->clientsMutex);
    state->displayed.clear();
    state->activeEditor.reset();
}
bool NativeCompanionServer::inverse(const Json& p) {
    if (!state || !state->desktop) return false;
    lock_guard lock(state->inverseMutex);
    state->nextInverse = p;
    state->inverseReady.notify_one();
    return true;
}
void NativeCompanionServer::stop() { state.reset(); }
} // namespace texline
