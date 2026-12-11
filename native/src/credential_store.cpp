#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include "credential_store.h"
#include "tex_engine.h"

#include <windows.h>
#include <dpapi.h>
#include <shlobj.h>
#include <algorithm>
#include <atomic>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>

namespace fs = std::filesystem;

namespace texline {

namespace {
struct ScopedZeroString {
    std::string& s;
    explicit ScopedZeroString(std::string& ref) : s(ref) {}
    ~ScopedZeroString() { if (!s.empty()) { SecureZeroMemory(s.data(), s.size()); s.clear(); } }
};
static std::mutex g_credIoMu;
static constexpr const char* kCredHeaderV2 = "TEXLINE_CRED_V2\n";
} // namespace

bool isValidCredProfileId(const std::string& pid) {
    if (pid.empty() || pid.size() > 64) return false;
    return std::all_of(pid.begin(), pid.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
    });
}

std::string normalizeCredOrigin(const std::string& rawUrl) {
    std::string s = rawUrl;
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n')) s.pop_back();
    size_t st = 0; while (st < s.size() && (s[st] == ' ' || s[st] == '\t')) ++st;
    s = s.substr(st);
    std::string scheme; int port = 443;
    if (s.rfind("https://", 0) == 0) { scheme = "https"; port = 443; s = s.substr(8); }
    else if (s.rfind("http://", 0) == 0) { scheme = "http"; port = 80; s = s.substr(7); }
    else return "";
    auto slash = s.find('/');
    std::string hp = (slash == std::string::npos) ? s : s.substr(0, slash), host = hp;
    if (!hp.empty() && hp.front() == '[') {
        auto rb = hp.find(']'); if (rb == std::string::npos) return "";
        host = hp.substr(0, rb + 1);
        if (rb + 1 < hp.size() && hp[rb + 1] == ':') port = std::atoi(hp.substr(rb + 2).c_str());
    } else if (auto col = hp.rfind(':'); col != std::string::npos) {
        host = hp.substr(0, col); port = std::atoi(hp.substr(col + 1).c_str());
    }
    if (host.empty() || port <= 0 || port > 65535) return "";
    std::transform(host.begin(), host.end(), host.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    return scheme + "://" + host + ":" + std::to_string(port);
}

static std::string fixedNativeOriginForProfile(const std::string& pid) {
    if (pid == "openai") return "https://api.openai.com:443";
    if (pid == "anthropic") return "https://api.anthropic.com:443";
    if (pid == "gemini_api") return "https://generativelanguage.googleapis.com:443";
    return "";
}

static fs::path credPathFor(const std::string& pid) {
    wchar_t* appData = nullptr; fs::path base;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &appData)) && appData) {
        base = fs::path(appData); CoTaskMemFree(appData);
    } else {
        wchar_t envBuf[MAX_PATH * 2]{};
        DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", envBuf, (DWORD)std::size(envBuf));
        base = (n > 0 && n < std::size(envBuf)) ? fs::path(std::wstring(envBuf, n)) : fs::temp_directory_path();
    }
    return base / L"TeXline" / L"credentials" / utf8ToWide(pid + ".bin");
}

static bool writeBinaryAtomicUnique(const fs::path& target, const BYTE* data, size_t len, std::string& err) {
    std::lock_guard<std::mutex> lk(g_credIoMu);
    std::error_code ec; fs::create_directories(target.parent_path(), ec);
    static std::atomic<uint64_t> seq{0};
    std::wstring tmp = target.wstring() + L".tmp." + std::to_wstring(GetCurrentProcessId()) + L"." + std::to_wstring(++seq);
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) { err = "Failed creating temporary credential file"; return false; }
    size_t off = 0; bool ok = true;
    while (off < len) {
        DWORD wr = 0, chunk = (DWORD)std::min<size_t>(len - off, 65536);
        if (!WriteFile(h, data + off, chunk, &wr, nullptr) || wr == 0) { ok = false; break; }
        off += wr;
    }
    if (ok && !FlushFileBuffers(h)) ok = false;
    CloseHandle(h);
    if (!ok || !MoveFileExW(tmp.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str()); err = ok ? "Failed finalizing encrypted credential" : "Failed writing or flushing encrypted credential"; return false;
    }
    return true;
}

bool credStoreSet(const std::string& pid, const std::string& secret, const std::string& origin, std::string& err) {
    if (!isValidCredProfileId(pid)) { err = "Invalid credential profile ID"; return false; }
    if (secret.empty() || secret.size() > 16384) { err = "Credential length out of range"; return false; }
    std::string normOrigin = fixedNativeOriginForProfile(pid);
    if (normOrigin.empty() && !origin.empty()) {
        normOrigin = normalizeCredOrigin(origin);
        if (normOrigin.empty()) { err = "Invalid credential origin URL"; return false; }
    }
    if (pid == "openai_compat" && normOrigin.empty()) { err = "Custom endpoint credential requires a valid host origin"; return false; }

    std::string plain;
    plain.reserve(std::strlen(kCredHeaderV2) + normOrigin.size() + 1 + secret.size());
    plain.append(kCredHeaderV2); plain.append(normOrigin); plain.push_back('\n'); plain.append(secret);
    ScopedZeroString wipePlain(plain);

    DATA_BLOB inBlob{(DWORD)plain.size(), reinterpret_cast<BYTE*>(plain.data())}, outBlob{};
    if (!CryptProtectData(&inBlob, L"TeXlineCredential", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &outBlob) || !outBlob.pbData || !outBlob.cbData) {
        err = "Windows DPAPI encryption failed"; return false;
    }
    bool saved = writeBinaryAtomicUnique(credPathFor(pid), outBlob.pbData, outBlob.cbData, err);
    SecureZeroMemory(outBlob.pbData, outBlob.cbData); LocalFree(outBlob.pbData);
    return saved;
}

bool credStoreGetInternal(const std::string& pid, const std::string& expectedOrigin, std::string& outSecret, std::string& err) {
    outSecret.clear();
    if (!isValidCredProfileId(pid)) { err = "Invalid credential profile ID"; return false; }
    std::string normExp = expectedOrigin.empty() ? "" : normalizeCredOrigin(expectedOrigin);
    if (normExp.empty()) { err = "Missing target endpoint origin"; return false; }

    std::string cipher;
    {
        std::lock_guard<std::mutex> lk(g_credIoMu);
        fs::path p = credPathFor(pid); std::error_code ec;
        if (!fs::is_regular_file(p, ec)) { err = "Credential not found"; return false; }
        auto sz = fs::file_size(p, ec);
        if (ec || sz == 0 || sz > 65536) { err = "Corrupt or oversized credential store entry"; return false; }
        std::ifstream ifs(p, std::ios::binary);
        if (!ifs) { err = "Credential not readable"; return false; }
        cipher.resize((size_t)sz); ifs.read(cipher.data(), (std::streamsize)sz);
        if (!ifs || (size_t)ifs.gcount() != (size_t)sz) { err = "Failed reading credential entry"; return false; }
    }

    DATA_BLOB inBlob{(DWORD)cipher.size(), reinterpret_cast<BYTE*>(cipher.data())}, outBlob{};
    LPWSTR desc = nullptr;
    BOOL ok = CryptUnprotectData(&inBlob, &desc, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &outBlob);
    if (desc) LocalFree(desc);
    if (!ok || !outBlob.pbData) { err = "Windows DPAPI decryption failed"; return false; }
    std::string plain(reinterpret_cast<const char*>(outBlob.pbData), outBlob.cbData);
    SecureZeroMemory(outBlob.pbData, outBlob.cbData); LocalFree(outBlob.pbData);
    ScopedZeroString wipePlain(plain);

    const size_t hdrLen = std::strlen(kCredHeaderV2);
    if (plain.size() > hdrLen && plain.compare(0, hdrLen, kCredHeaderV2) == 0) {
        auto nl = plain.find('\n', hdrLen);
        if (nl == std::string::npos || nl + 1 >= plain.size()) { err = "Corrupt credential envelope"; return false; }
        std::string bound = plain.substr(hdrLen, nl - hdrLen);
        if (bound.empty() || bound != normExp) { err = "Stored API key is bound to a different endpoint origin; re-enter key for this URL"; return false; }
        outSecret.assign(plain.data() + nl + 1, plain.size() - (nl + 1));
        return !outSecret.empty();
    }

    std::string fixed = fixedNativeOriginForProfile(pid);
    if (!fixed.empty() && fixed == normExp) {
        if (!plain.empty() && plain.front() == '{') {
            Json env;
            if (Json::parse(plain, env) && env.type == Json::Object && env.get("secret") && env.get("secret")->type == Json::String) {
                std::string bo = env.get("origin") ? env.get("origin")->asString() : "", secVal = env.get("secret")->asString();
                if (auto* sp = const_cast<Json*>(env.get("secret"))) { if (!sp->str.empty()) SecureZeroMemory(sp->str.data(), sp->str.size()); sp->str.clear(); }
                if (!bo.empty() && bo != normExp) { if (!secVal.empty()) SecureZeroMemory(secVal.data(), secVal.size()); err = "Stored API key is bound to a different endpoint origin"; return false; }
                outSecret = std::move(secVal); return !outSecret.empty();
            }
        }
        outSecret = plain; return !outSecret.empty();
    }
    err = "Custom endpoint credential must be re-saved to bind its host origin";
    return false;
}

bool credStoreExists(const std::string& pid) {
    if (!isValidCredProfileId(pid)) return false;
    std::error_code ec; fs::path p = credPathFor(pid);
    auto sz = fs::is_regular_file(p, ec) ? fs::file_size(p, ec) : 0;
    return !ec && sz > 0 && sz <= 65536;
}

bool credStoreDelete(const std::string& pid) {
    if (!isValidCredProfileId(pid)) return false;
    std::lock_guard<std::mutex> lk(g_credIoMu);
    std::error_code ec; fs::path p = credPathFor(pid);
    return !fs::exists(p, ec) || fs::remove(p, ec);
}

Json credStoreStatusJson(const std::vector<std::string>& pids) {
    Json res = Json::object(), map = Json::object();
    for (const auto& pid : pids) if (isValidCredProfileId(pid)) map[pid] = credStoreExists(pid);
    res["statuses"] = std::move(map);
    return res;
}

Json credStoreDpapiSelfTest() {
    Json res = Json::object(); res["ok"] = false;
    std::string sample = "texline-dpapi-selftest-v3";
    DATA_BLOB inB{(DWORD)sample.size(), reinterpret_cast<BYTE*>(sample.data())}, encB{}, decB{};
    if (!CryptProtectData(&inB, L"TeXlineTest", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &encB) || !encB.pbData) { res["error"] = "CryptProtectData failed"; return res; }
    bool differs = encB.cbData != sample.size() || std::memcmp(encB.pbData, sample.data(), sample.size()) != 0;
    BOOL decOk = CryptUnprotectData(&encB, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &decB);
    LocalFree(encB.pbData);
    if (!decOk || !decB.pbData) { res["error"] = "CryptUnprotectData failed"; return res; }
    std::string rt(reinterpret_cast<const char*>(decB.pbData), decB.cbData);
    SecureZeroMemory(decB.pbData, decB.cbData); LocalFree(decB.pbData);
    res["ok"] = (differs && rt == sample); res["ciphertextDiffers"] = differs;
    return res;
}

} // namespace texline
