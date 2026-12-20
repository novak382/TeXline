#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include "agent_engine.h"
#include "credential_store.h"
#include "extra_ops.h"
#include "version_gen.h"
#include "tex_engine.h"

#include <windows.h>
#include <objbase.h>
#include <winhttp.h>
#include <shlobj.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <vector>

namespace fs = std::filesystem;

namespace texline {
namespace {

template <typename Str> struct ScopedZero {
    Str& s;
    explicit ScopedZero(Str& r) : s(r) {}
    ~ScopedZero() { if (!s.empty()) { SecureZeroMemory(s.data(), s.size() * sizeof(typename Str::value_type)); s.clear(); } }
};

struct ManagedWorker { std::shared_ptr<std::atomic<bool>> done; std::thread th; };
struct ResolvedCli { bool found = false, executable = false; std::wstring displayPath, exePath; std::vector<std::wstring> prefixArgs; };
struct AgentJob {
    std::string jobId;
    std::atomic<bool> cancelled{false}, finished{false};
    std::mutex handleMu; HANDLE hJob = nullptr; HINTERNET hReq = nullptr;
    void cancelNow() {
        cancelled.store(true);
        HINTERNET hr = nullptr;
        {
            std::lock_guard<std::mutex> lk(handleMu);
            if (hJob) TerminateJobObject(hJob, 1);
            hr = hReq; hReq = nullptr;
        }
        if (hr) WinHttpCloseHandle(hr);
    }
};

std::atomic<bool> g_shuttingDown{false};
std::mutex g_jobsMu, g_workersMu;
std::unordered_map<std::string, std::shared_ptr<AgentJob>> g_jobs;
std::vector<ManagedWorker> g_workers;

bool launchManagedWorker(std::function<void()> fn) {
    std::lock_guard<std::mutex> lk(g_workersMu);
    if (g_shuttingDown.load()) return false;
    for (auto it = g_workers.begin(); it != g_workers.end(); ) {
        if (it->done->load()) { if (it->th.joinable()) it->th.join(); it = g_workers.erase(it); } else ++it;
    }
    auto flag = std::make_shared<std::atomic<bool>>(false);
    g_workers.push_back({flag, std::thread([flag, f = std::move(fn)]() mutable { f(); flag->store(true); })});
    return true;
}

void registerJob(const std::shared_ptr<AgentJob>& job) {
    std::shared_ptr<AgentJob> prev;
    { std::lock_guard<std::mutex> lk(g_jobsMu); if (auto it = g_jobs.find(job->jobId); it != g_jobs.end()) prev = std::move(it->second); g_jobs[job->jobId] = job; }
    if (prev) prev->cancelNow();
}
void unregisterJob(const std::string& id, const AgentJob* exp) {
    std::lock_guard<std::mutex> lk(g_jobsMu);
    if (auto it = g_jobs.find(id); it != g_jobs.end() && it->second.get() == exp) g_jobs.erase(it);
}

void emitTerminal(const std::shared_ptr<AgentJob>& job, const AgentEventEmitter& emit, const std::string& kind, const std::string& payload = "") {
    if (job->finished.exchange(true) || g_shuttingDown.load()) return;
    Json ev = Json::object(); ev["jobId"] = job->jobId; ev["kind"] = kind;
    if (kind == "done") ev["text"] = payload; else if (kind == "error") ev["error"] = payload;
    emit(ev);
}

std::wstring quoteArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) return arg;
    std::wstring out = L"\"";
    for (auto it = arg.begin(); ; ++it) {
        size_t bs = 0; while (it != arg.end() && *it == L'\\') { ++it; ++bs; }
        if (it == arg.end()) { out.append(bs * 2, L'\\'); break; }
        if (*it == L'"') { out.append(bs * 2 + 1, L'\\'); out.push_back(L'"'); }
        else { out.append(bs, L'\\'); out.push_back(*it); }
    }
    return out + L"\"";
}

std::string trimLine(std::string s) {
    while (!s.empty() && (s.back() == '\r' || s.back() == '\n' || s.back() == ' ' || s.back() == '\t')) s.pop_back();
    size_t i = 0; while (i < s.size() && (s[i] == '\r' || s[i] == '\n' || s[i] == ' ' || s[i] == '\t')) ++i;
    return s.substr(i);
}

std::vector<fs::path> getTrustedSearchDirs() {
    std::vector<fs::path> dirs; std::error_code ec;
    auto push = [&](const fs::path& p) {
        if (p.empty() || !p.is_absolute() || !fs::is_directory(p, ec)) return;
        std::wstring low = p.wstring(); std::transform(low.begin(), low.end(), low.begin(), ::towlower);
        for (const auto& ex : dirs) { std::wstring el = ex.wstring(); std::transform(el.begin(), el.end(), el.begin(), ::towlower); if (el == low) return; }
        dirs.push_back(p);
    };
    wchar_t buf[32768]{};
    auto envP = [&](const wchar_t* k) -> fs::path { DWORD n = GetEnvironmentVariableW(k, buf, 2048); return (n > 0 && n < 2048) ? fs::path(std::wstring(buf, n)) : fs::path(); };
    if (auto p = envP(L"APPDATA"); !p.empty()) push(p / L"npm");
    if (auto p = envP(L"LOCALAPPDATA"); !p.empty()) { push(p / L"Programs"); push(p / L"Microsoft" / L"WinGet" / L"Links"); }
    if (auto p = envP(L"USERPROFILE"); !p.empty()) { push(p / L".local" / L"bin"); push(p / L".cargo" / L"bin"); }
    push(L"C:\\Program Files\\nodejs");
    if (DWORD n = GetEnvironmentVariableW(L"PATH", buf, (DWORD)std::size(buf)); n > 0 && n < std::size(buf)) {
        std::wstring pe(buf, n);
        for (size_t pos = 0; pos < pe.size(); ) {
            auto semi = pe.find(L';', pos);
            std::wstring part = (semi == std::wstring::npos) ? pe.substr(pos) : pe.substr(pos, semi - pos);
            if (part.size() >= 2 && part.front() == L'"' && part.back() == L'"') part = part.substr(1, part.size() - 2);
            if (!part.empty() && part != L".") push(fs::path(part));
            if (semi == std::wstring::npos) break;
            pos = semi + 1;
        }
    }
    return dirs;
}

ResolvedCli resolveCliBinary(const std::string& cliId) {
    ResolvedCli out; if (cliId != "codex" && cliId != "claude" && cliId != "gemini") return out;
    std::wstring nameW = utf8ToWide(cliId); auto dirs = getTrustedSearchDirs(); std::error_code ec;
    std::wstring nodeExe;
    for (const auto& d : dirs) if (fs::is_regular_file(d / L"node.exe", ec)) { nodeExe = (d / L"node.exe").wstring(); break; }
    for (const auto& d : dirs) {
        fs::path exe = d / (nameW + L".exe");
        if (fs::is_regular_file(exe, ec)) return {true, true, exe.wstring(), exe.wstring(), {}};
    }
    for (const auto& d : dirs) {
        fs::path cmd = d / (nameW + L".cmd");
        if (!fs::is_regular_file(cmd, ec)) continue;
        if (!nodeExe.empty()) {
            std::ifstream ifs(cmd, std::ios::binary); std::ostringstream oss; oss << ifs.rdbuf(); std::string txt = oss.str();
            for (const char* mkLit : {"%dp0%\\node_modules\\", "%~dp0\\node_modules\\"}) {
                std::string mk(mkLit);
                auto idx = txt.find(mk); if (idx == std::string::npos) continue;
                auto end = txt.find('"', idx); if (end == std::string::npos) end = txt.find_first_of(" \r\n", idx);
                if (end == std::string::npos || end <= idx + mk.size()) continue;
                fs::path js = cmd.parent_path() / utf8ToWide("node_modules\\" + txt.substr(idx + mk.size(), end - (idx + mk.size())));
                if (fs::is_regular_file(js, ec)) return {true, true, cmd.wstring(), nodeExe, {js.wstring()}};
            }
        }
        return {true, false, cmd.wstring(), L"", {}};
    }
    return out;
}

std::wstring makeExclusiveScratchDir() {
    std::error_code ec; fs::path root = fs::temp_directory_path(ec);
    if (ec || root.empty()) return {};
    for (int i = 0; i < 8; ++i) {
        GUID g{}; if (FAILED(CoCreateGuid(&g))) return {};
        wchar_t buf[64]{};
        swprintf(buf, std::size(buf), L"%08lx%04x%04x%02x%02x%02x%02x%02x%02x%02x%02x",
                 g.Data1, g.Data2, g.Data3, g.Data4[0], g.Data4[1], g.Data4[2], g.Data4[3], g.Data4[4], g.Data4[5], g.Data4[6], g.Data4[7]);
        fs::path dir = root / (L"texline-agent-" + std::wstring(buf));
        if (CreateDirectoryW(dir.c_str(), nullptr)) return dir.wstring();
    }
    return {};
}

void removeExclusiveScratchDir(const std::wstring& dir) {
    if (dir.empty()) return;
    DWORD a = GetFileAttributesW(dir.c_str());
    if (a == INVALID_FILE_ATTRIBUTES || (a & FILE_ATTRIBUTE_REPARSE_POINT)) return;
    std::error_code ec; fs::remove_all(fs::path(dir), ec);
}

struct CliStreamState { std::string accumulated, turnError; std::unordered_map<std::string, std::string> codexItems; bool sawTurnFailed = false; };

void parseCliJsonLine(const std::string& cliId, const std::string& line, CliStreamState& st, const std::string& jobId, const AgentEventEmitter& emit) {
    std::string trimmed = trimLine(line); if (trimmed.empty()) return;
    Json j; if (!Json::parse(trimmed, j) || j.type != Json::Object) return;
    std::string type = j.get("type") ? j.get("type")->asString() : "";
    auto delta = [&](const std::string& txt) {
        if (txt.empty()) return;
        st.accumulated += txt;
        Json ev = Json::object(); ev["jobId"] = jobId; ev["kind"] = "delta"; ev["text"] = txt; emit(ev);
    };
    if (type == "turn.failed" || type == "error") {
        st.sawTurnFailed = true;
        if (j.get("error") && j.get("error")->get("message")) st.turnError = j.get("error")->get("message")->asString();
        else if (j.get("message") && j.get("message")->type == Json::String) st.turnError = j.get("message")->asString();
        return;
    }
    if (cliId == "codex") {
        if (type == "item.completed" || type == "item.updated") {
            const Json* it = j.get("item");
            if (it && it->get("type") && it->get("type")->asString() == "agent_message" && it->get("text") && it->get("text")->type == Json::String) {
                std::string id = (it->get("id") && it->get("id")->type == Json::String) ? it->get("id")->asString() : "__default__";
                const std::string& full = it->get("text")->asString();
                std::string& prev = st.codexItems[id];
                if (full.size() > prev.size() && full.rfind(prev, 0) == 0) {
                    if (!st.accumulated.empty() && prev.empty()) delta("\n");
                    std::string d = full.substr(prev.size()); prev = full; delta(d);
                } else if (prev.empty() && !full.empty()) {
                    if (!st.accumulated.empty()) delta("\n");
                    prev = full;
                    delta(full);
                }
            }
        } else if (type == "response.output_text.delta" && j.get("delta")) delta(j.get("delta")->asString());
    } else if (cliId == "claude") {
        if (type == "stream_event" && j.get("event")) {
            const Json* ev = j.get("event");
            if (ev->get("type") && ev->get("type")->asString() == "content_block_delta" && ev->get("delta") && ev->get("delta")->get("text")) delta(ev->get("delta")->get("text")->asString());
        } else if (type == "assistant" && st.accumulated.empty() && j.get("message") && j.get("message")->get("content") && j.get("message")->get("content")->type == Json::Array) {
            for (const auto& b : j.get("message")->get("content")->arr)
                if (b.get("type") && b.get("type")->asString() == "text" && b.get("text")) delta(b.get("text")->asString());
        } else if (type == "result") {
            if (j.get("is_error") && j.get("is_error")->asBool()) { st.sawTurnFailed = true; if (j.get("result") && j.get("result")->type == Json::String) st.turnError = j.get("result")->asString(); }
            else if (st.accumulated.empty() && j.get("result") && j.get("result")->type == Json::String) delta(j.get("result")->asString());
        }
    } else if (cliId == "gemini") {
        if (type == "message" && j.get("role") && j.get("role")->asString() == "assistant" && j.get("content")) delta(j.get("content")->asString());
        else if (j.get("delta") && j.get("delta")->type == Json::String) delta(j.get("delta")->asString());
        else if (type == "result" && st.accumulated.empty() && j.get("response") && j.get("response")->type == Json::String) delta(j.get("response")->asString());
    }
}

struct ParsedUrl { bool ok = false, https = true, isLoopback = false; std::wstring host, basePath; int port = 443; std::string canonicalOrigin; };

ParsedUrl parseProviderUrl(const std::string& raw) {
    ParsedUrl u; std::string s = trimLine(raw);
    if (s.rfind("https://", 0) == 0) { u.https = true; u.port = 443; s = s.substr(8); }
    else if (s.rfind("http://", 0) == 0) { u.https = false; u.port = 80; s = s.substr(7); }
    else return u;
    auto slash = s.find('/');
    std::string hp = (slash == std::string::npos) ? s : s.substr(0, slash), pp = (slash == std::string::npos) ? "" : s.substr(slash), host = hp;
    while (!pp.empty() && pp.back() == '/') pp.pop_back();
    if (!hp.empty() && hp.front() == '[') {
        auto rb = hp.find(']'); if (rb == std::string::npos) return u;
        host = hp.substr(0, rb + 1);
        if (rb + 1 < hp.size() && hp[rb + 1] == ':') u.port = std::atoi(hp.substr(rb + 2).c_str());
    } else if (auto col = hp.rfind(':'); col != std::string::npos) {
        host = hp.substr(0, col); u.port = std::atoi(hp.substr(col + 1).c_str());
    }
    if (host.empty() || u.port <= 0 || u.port > 65535) return u;
    std::string low = host; std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    u.isLoopback = (low == "127.0.0.1" || low == "localhost" || low == "[::1]");
    if (!u.https && !u.isLoopback) return u;
    u.host = utf8ToWide(host); u.basePath = utf8ToWide(pp);
    u.canonicalOrigin = (u.https ? "https://" : "http://") + low + ":" + std::to_string(u.port);
    u.ok = true; return u;
}

bool isSafeModelName(const std::string& m) {
    if (m.empty() || m.size() > 128) return false;
    return std::all_of(m.begin(), m.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == ':' || c == '/';
    });
}

bool isSafeEffortName(const std::string& e) {
    return !e.empty() && e.size() <= 24 && std::all_of(e.begin(), e.end(), [](unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
    });
}

std::string readSmallUtf8File(const fs::path& p, size_t maxBytes = 4 * 1024 * 1024) {
    std::error_code ec;
    if (!fs::is_regular_file(p, ec)) return {};
    auto sz = fs::file_size(p, ec);
    if (ec || sz == 0 || sz > maxBytes) return {};
    std::ifstream ifs(p, std::ios::binary);
    if (!ifs) return {};
    std::ostringstream oss; oss << ifs.rdbuf(); return oss.str();
}

Json makeModelCap(const std::string& id, const std::string& name, const std::string& defEff,
                  const std::vector<std::string>& efforts, const std::vector<std::pair<std::string, std::string>>& tiers) {
    Json o = Json::object(), ea = Json::array(), ta = Json::array();
    o["id"] = id; o["name"] = name.empty() ? id : name; o["defaultEffort"] = defEff;
    for (const auto& e : efforts) ea.arr.push_back(Json(e));
    for (const auto& t : tiers) { Json ti = Json::object(); ti["id"] = t.first; ti["name"] = t.second; ta.arr.push_back(std::move(ti)); }
    o["efforts"] = std::move(ea); o["serviceTiers"] = std::move(ta);
    return o;
}

std::string extractTomlTopString(const std::string& toml, const std::string& key) {
    std::istringstream iss(toml); std::string line;
    while (std::getline(iss, line)) {
        std::string t = trimLine(line);
        if (t.empty() || t[0] == '#') continue;
        if (t[0] == '[') break;
        if (t.rfind(key, 0) != 0) continue;
        size_t pos = key.size();
        while (pos < t.size() && (t[pos] == ' ' || t[pos] == '\t')) ++pos;
        if (pos >= t.size() || t[pos] != '=') continue;
        std::string val = trimLine(t.substr(pos + 1));
        if (auto hash = val.find('#'); hash != std::string::npos) val = trimLine(val.substr(0, hash));
        if (val.size() >= 2 && ((val.front() == '"' && val.back() == '"') || (val.front() == '\'' && val.back() == '\''))) {
            return val.substr(1, val.size() - 2);
        }
    }
    return {};
}

std::wstring getEnvW(const wchar_t* key) {
    wchar_t buf[2048]{};
    DWORD n = GetEnvironmentVariableW(key, buf, static_cast<DWORD>(std::size(buf)));
    return (n > 0 && n < std::size(buf)) ? std::wstring(buf, n) : std::wstring();
}

Json discoverCodexCapabilities() {
    Json cap = Json::object(), models = Json::array();
    cap["fromPlanCache"] = false; cap["defaultModel"] = ""; cap["defaultEffort"] = ""; cap["defaultServiceTier"] = "standard";
    std::vector<fs::path> homes;
    auto pushHome = [&](const fs::path& h) { if (!h.empty()) homes.push_back(h); };
    if (std::wstring ch = getEnvW(L"CODEX_HOME"); !ch.empty()) pushHome(fs::path(ch));
    if (std::wstring up = getEnvW(L"USERPROFILE"); !up.empty()) pushHome(fs::path(up) / L".codex");
    pushHome(fs::path(L"C:\\CodexHome"));

    std::error_code ec;
    fs::path chosen;
    for (const auto& h : homes) {
        if (fs::is_regular_file(h / L"models_cache.json", ec)) { chosen = h; break; }
    }
    if (chosen.empty()) {
        for (const auto& h : homes) {
            if (fs::is_regular_file(h / L"config.toml", ec)) { chosen = h; break; }
        }
    }
    if (!chosen.empty()) {
        std::string cfgTxt = readSmallUtf8File(chosen / L"config.toml", 512 * 1024);
        if (!cfgTxt.empty()) {
            std::string dm = extractTomlTopString(cfgTxt, "model");
            std::string de = extractTomlTopString(cfgTxt, "model_reasoning_effort");
            std::string dt = extractTomlTopString(cfgTxt, "service_tier");
            if (isSafeModelName(dm)) cap["defaultModel"] = dm;
            if (isSafeEffortName(de)) cap["defaultEffort"] = de;
            if (dt == "priority" || dt == "fast") cap["defaultServiceTier"] = "fast";
        }
        std::string cacheTxt = readSmallUtf8File(chosen / L"models_cache.json");
        Json parsed;
        if (!cacheTxt.empty() && Json::parse(cacheTxt, parsed) && parsed.type == Json::Object &&
            parsed.get("models") && parsed.get("models")->type == Json::Array) {
            struct RawMod { int prio; Json item; };
            std::vector<RawMod> list;
            for (const auto& m : parsed.get("models")->arr) {
                if (m.type != Json::Object) continue;
                std::string slug = m.get("slug") ? m.get("slug")->asString() : "";
                std::string vis = m.get("visibility") ? m.get("visibility")->asString() : "list";
                if (!isSafeModelName(slug) || vis == "hide") continue;
                std::string dname = (m.get("display_name") && !m.get("display_name")->asString().empty()) ? m.get("display_name")->asString() : slug;
                std::string defE = m.get("default_reasoning_level") ? m.get("default_reasoning_level")->asString() : "";
                std::vector<std::string> effs;
                if (const Json* srl = m.get("supported_reasoning_levels"); srl && srl->type == Json::Array) {
                    for (const auto& lv : srl->arr) {
                        std::string e = (lv.type == Json::Object && lv.get("effort")) ? lv.get("effort")->asString() : lv.asString();
                        if (isSafeEffortName(e)) effs.push_back(e);
                    }
                }
                std::vector<std::pair<std::string, std::string>> tiers;
                if (const Json* st = m.get("service_tiers"); st && st->type == Json::Array) {
                    for (const auto& t : st->arr) {
                        if (t.type != Json::Object) continue;
                        std::string tid = t.get("id") ? t.get("id")->asString() : "";
                        std::string tn = t.get("name") ? t.get("name")->asString() : tid;
                        if (tid == "priority" || tid == "fast") tiers.emplace_back("fast", tn.empty() ? "Fast" : tn);
                    }
                }
                if (tiers.empty()) {
                    if (const Json* ast = m.get("additional_speed_tiers"); ast && ast->type == Json::Array) {
                        for (const auto& t : ast->arr) {
                            if (t.asString() == "fast" || t.asString() == "priority") { tiers.emplace_back("fast", "Fast"); break; }
                        }
                    }
                }
                int prio = m.get("priority") ? m.get("priority")->asInt(999) : 999;
                list.push_back({prio, makeModelCap(slug, dname, defE, effs, tiers)});
            }
            std::stable_sort(list.begin(), list.end(), [](const RawMod& a, const RawMod& b) { return a.prio < b.prio; });
            for (auto& rm : list) models.arr.push_back(std::move(rm.item));
            if (!models.arr.empty()) cap["fromPlanCache"] = true;
        }
    }
    if (models.arr.empty()) {
        models.arr.push_back(makeModelCap("", "Auto", "medium", {"low", "medium", "high", "xhigh"}, {}));
    }
    cap["models"] = std::move(models);
    return cap;
}

Json discoverClaudeCapabilities() {
    Json cap = Json::object(), models = Json::array();
    cap["fromPlanCache"] = false; cap["defaultModel"] = "default"; cap["defaultEffort"] = "medium"; cap["defaultServiceTier"] = "standard";
    std::wstring cd = getEnvW(L"CLAUDE_CONFIG_DIR");
    if (cd.empty()) { if (std::wstring up = getEnvW(L"USERPROFILE"); !up.empty()) cd = (fs::path(up) / L".claude").wstring(); }
    if (!cd.empty()) {
        Json parsed; std::string txt = readSmallUtf8File(fs::path(cd) / L"settings.json", 256 * 1024);
        if (!txt.empty() && Json::parse(txt, parsed) && parsed.type == Json::Object) {
            if (parsed.get("model") && !parsed.get("model")->asString().empty()) cap["defaultModel"] = parsed.get("model")->asString();
            if (parsed.get("effort") && isSafeEffortName(parsed.get("effort")->asString())) cap["defaultEffort"] = parsed.get("effort")->asString();
        }
    }
    models.arr.push_back(makeModelCap("default", "Auto", "medium", {"low", "medium", "high", "max"}, {}));
    models.arr.push_back(makeModelCap("sonnet", "Sonnet", "medium", {"low", "medium", "high", "max"}, {}));
    models.arr.push_back(makeModelCap("opus", "Opus", "high", {"low", "medium", "high", "max"}, {}));
    models.arr.push_back(makeModelCap("fable", "Fable", "high", {"low", "medium", "high", "max"}, {}));
    models.arr.push_back(makeModelCap("haiku", "Haiku", "", {}, {}));
    cap["models"] = std::move(models);
    return cap;
}

Json discoverGeminiCapabilities() {
    Json cap = Json::object(), models = Json::array();
    cap["fromPlanCache"] = false; cap["defaultModel"] = "auto"; cap["defaultEffort"] = ""; cap["defaultServiceTier"] = "standard";
    if (std::wstring up = getEnvW(L"USERPROFILE"); !up.empty()) {
        Json parsed; std::string txt = readSmallUtf8File(fs::path(up) / L".gemini" / L"settings.json", 256 * 1024);
        if (!txt.empty() && Json::parse(txt, parsed) && parsed.type == Json::Object) {
            if (parsed.get("model") && parsed.get("model")->type == Json::Object && parsed.get("model")->get("name"))
                cap["defaultModel"] = parsed.get("model")->get("name")->asString();
        }
    }
    models.arr.push_back(makeModelCap("auto", "Auto", "", {}, {}));
    models.arr.push_back(makeModelCap("pro", "Pro", "", {}, {}));
    models.arr.push_back(makeModelCap("flash", "Flash", "", {}, {}));
    models.arr.push_back(makeModelCap("flash-lite", "Flash Lite", "", {}, {}));
    cap["models"] = std::move(models);
    return cap;
}

bool isOllamaInstalled() {
    auto dirs = getTrustedSearchDirs(); std::error_code ec;
    wchar_t buf[2048]{};
    if (DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, (DWORD)std::size(buf)); n > 0 && n < std::size(buf)) {
        dirs.push_back(fs::path(std::wstring(buf, n)) / L"Programs" / L"Ollama");
    }
    for (const auto& d : dirs) if (fs::is_regular_file(d / L"ollama.exe", ec)) return true;
    return false;
}

Json discoverOllamaTags() {
    Json arr = Json::array();
    if (!isOllamaInstalled()) return arr;
    HINTERNET hSess = WinHttpOpen(TEXLINE_VERSION_UA_WSTR, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!hSess) return arr;
    DWORD retries = 0;
    WinHttpSetOption(hSess, WINHTTP_OPTION_CONNECT_RETRIES, &retries, sizeof(retries));
    WinHttpSetTimeouts(hSess, 200, 200, 400, 500);
    HINTERNET hConn = WinHttpConnect(hSess, L"127.0.0.1", 11434, 0);
    HINTERNET hReq = hConn ? WinHttpOpenRequest(hConn, L"GET", L"/api/tags", nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0) : nullptr;
    std::string body;
    if (hReq && WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) && WinHttpReceiveResponse(hReq, nullptr)) {
        DWORD sc = 0, scSz = sizeof(sc);
        WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &sc, &scSz, WINHTTP_NO_HEADER_INDEX);
        if (sc >= 200 && sc < 300) {
            char buf[4096]; DWORD n = 0;
            while (WinHttpReadData(hReq, buf, sizeof(buf), &n) && n > 0 && body.size() < 262144) body.append(buf, n);
        }
    }
    if (hReq) WinHttpCloseHandle(hReq);
    if (hConn) WinHttpCloseHandle(hConn);
    WinHttpCloseHandle(hSess);
    Json parsed;
    if (!body.empty() && Json::parse(body, parsed) && parsed.get("models") && parsed.get("models")->type == Json::Array) {
        for (const auto& m : parsed.get("models")->arr) {
            std::string nm = m.get("name") ? m.get("name")->asString() : "";
            if (isSafeModelName(nm)) arr.arr.push_back(Json(nm));
        }
    }
    return arr;
}

Json buildChatMessages(const std::string& sysPrompt, const std::string& userPrompt) {
    Json msgs = Json::array();
    if (!sysPrompt.empty()) { Json sm = Json::object(); sm["role"] = "system"; sm["content"] = sysPrompt; msgs.arr.push_back(std::move(sm)); }
    Json um = Json::object(); um["role"] = "user"; um["content"] = userPrompt; msgs.arr.push_back(std::move(um));
    return msgs;
}

} // namespace

Json agentDiscoverClis() {
    Json res = Json::object(), arr = Json::array();
    if (g_shuttingDown.load()) { res["clis"] = std::move(arr); return res; }
    std::wstring scratch = makeExclusiveScratchDir();
    for (const std::string& id : {std::string("codex"), std::string("claude"), std::string("gemini")}) {
        if (g_shuttingDown.load()) break;
        ResolvedCli r = resolveCliBinary(id);
        Json item = Json::object();
        item["id"] = id; item["installed"] = r.found; item["executable"] = r.executable; item["executablePath"] = wideToUtf8(r.displayPath);
        item["version"] = ""; item["authState"] = r.found ? "unknown" : "missing"; item["detail"] = "";
        if (r.found && r.executable && !scratch.empty()) {
            auto va = r.prefixArgs; va.push_back(L"--version");
            Json vp = runProcessArgs(r.exePath, va, scratch, "", 5000);
            std::string vo = trimLine(vp.get("stdout") ? vp.get("stdout")->asString() : "");
            if (vo.empty()) vo = trimLine(vp.get("stderr") ? vp.get("stderr")->asString() : "");
            item["version"] = trimLine(vo.substr(0, vo.find('\n'))).substr(0, 80);
            if (id == "codex") {
                auto aa = r.prefixArgs; aa.push_back(L"login"); aa.push_back(L"status");
                Json ap = runProcessArgs(r.exePath, aa, scratch, "", 6000);
                std::string c = trimLine((ap.get("stdout") ? ap.get("stdout")->asString() : "") + " " + (ap.get("stderr") ? ap.get("stderr")->asString() : ""));
                item["authState"] = (ap.get("ok") && ap.get("ok")->asBool()) ? "ready" : "signed_out";
                item["detail"] = c.substr(0, 120);
                item["capabilities"] = discoverCodexCapabilities();
            } else if (id == "claude") {
                auto aa = r.prefixArgs; aa.push_back(L"auth"); aa.push_back(L"status");
                Json ap = runProcessArgs(r.exePath, aa, scratch, "", 6000);
                std::string out = trimLine(ap.get("stdout") ? ap.get("stdout")->asString() : ""); Json parsed;
                if (Json::parse(out, parsed) && parsed.get("loggedIn") && parsed.get("loggedIn")->asBool()) {
                    item["authState"] = "ready"; item["detail"] = parsed.get("authMethod") ? parsed.get("authMethod")->asString() : "logged in";
                } else if (ap.get("ok") && ap.get("ok")->asBool() && out.find("true") != std::string::npos) item["authState"] = "ready";
                else item["authState"] = "signed_out";
                item["capabilities"] = discoverClaudeCapabilities();
            } else {
                item["detail"] = "Sign in or run once to verify account eligibility";
                item["capabilities"] = discoverGeminiCapabilities();
            }
        } else if (r.found) item["detail"] = "Unsupported wrapper shim";
        arr.arr.push_back(std::move(item));
    }
    removeExclusiveScratchDir(scratch);
    res["clis"] = std::move(arr);
    res["ollamaModels"] = discoverOllamaTags();
    return res;
}

void agentDiscoverClisAsync(std::function<void(const Json&)> onDone) {
    if (!launchManagedWorker([cb = std::move(onDone)]() { Json r = agentDiscoverClis(); if (!g_shuttingDown.load()) cb(r); })) {
        Json e = Json::object(); e["clis"] = Json::array(); onDone(e);
    }
}

Json agentOpenCliLogin(const std::string& cliId) {
    Json res = Json::object(); res["ok"] = false;
    ResolvedCli r = resolveCliBinary(cliId);
    if (!r.found || !r.executable) { res["error"] = "CLI executable not found: " + cliId; return res; }
    std::vector<std::wstring> args = r.prefixArgs;
    if (cliId == "codex") args.push_back(L"login");
    else if (cliId == "claude") { args.push_back(L"auth"); args.push_back(L"login"); }
    std::wstring cmd = quoteArg(r.exePath);
    for (const auto& a : args) { cmd.push_back(L' '); cmd += quoteArg(a); }
    std::wstring scratch = makeExclusiveScratchDir();
    if (scratch.empty()) { res["error"] = "Failed creating isolated scratch directory"; return res; }
    STARTUPINFOW si{sizeof(si)}; PROCESS_INFORMATION pi{};
    if (!CreateProcessW(r.exePath.c_str(), cmd.data(), nullptr, nullptr, FALSE, CREATE_NEW_CONSOLE, nullptr, scratch.c_str(), &si, &pi)) {
        removeExclusiveScratchDir(scratch); res["error"] = "Failed launching interactive CLI login console"; return res;
    }
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    res["ok"] = true; res["message"] = "Launched official " + cliId + " login window"; return res;
}

Json agentStartCliJob(const std::string& jobId, const std::string& cliId, const std::string& prompt,
                      const std::string& model, const std::string& reasoningEffort, const std::string& serviceTier,
                      AgentEventEmitter emit) {
    Json res = Json::object(); res["ok"] = false;
    if (g_shuttingDown.load()) { res["error"] = "Application is shutting down"; return res; }
    ResolvedCli r = resolveCliBinary(cliId);
    if (!r.found || !r.executable) { res["error"] = "CLI agent not installed or unsupported wrapper: " + cliId; return res; }

    auto job = std::make_shared<AgentJob>(); job->jobId = jobId; registerJob(job);
    std::vector<std::wstring> args = r.prefixArgs;
    if (cliId == "codex") {
        args.insert(args.end(), {L"exec", L"--ignore-user-config", L"--json", L"--ephemeral", L"--sandbox", L"read-only", L"--skip-git-repo-check"});
        if (isSafeModelName(model)) { args.push_back(L"-m"); args.push_back(utf8ToWide(model)); }
        if (isSafeEffortName(reasoningEffort)) { args.push_back(L"-c"); args.push_back(L"model_reasoning_effort=\"" + utf8ToWide(reasoningEffort) + L"\""); }
        if (serviceTier == "fast" || serviceTier == "priority") { args.push_back(L"-c"); args.push_back(L"service_tier=\"fast\""); }
        else if (serviceTier == "flex") { args.push_back(L"-c"); args.push_back(L"service_tier=\"flex\""); }
        args.push_back(L"-");
    } else if (cliId == "claude") {
        args.insert(args.end(), {L"-p", L"--output-format", L"stream-json", L"--verbose", L"--include-partial-messages", L"--tools", L"", L"--strict-mcp-config", L"--no-session-persistence"});
        if (isSafeModelName(model) && model != "default") { args.push_back(L"--model"); args.push_back(utf8ToWide(model)); }
        if (isSafeEffortName(reasoningEffort)) { args.push_back(L"--effort"); args.push_back(utf8ToWide(reasoningEffort)); }
    } else if (cliId == "gemini") {
        args.insert(args.end(), {L"--approval-mode", L"plan", L"-p", L"Respond strictly using the TeXline response instructions supplied on stdin. Do not invoke any tools.", L"--output-format", L"stream-json"});
        if (isSafeModelName(model) && model != "auto") { args.push_back(L"--model"); args.push_back(utf8ToWide(model)); }
    }

    bool launched = launchManagedWorker([job, r, args, cliId, prompt, emit = std::move(emit)]() {
        auto fail = [&](const std::string& msg) { emitTerminal(job, emit, "error", msg); unregisterJob(job->jobId, job.get()); };
        std::wstring scratch = makeExclusiveScratchDir();
        if (scratch.empty()) return fail("Failed creating isolated scratch directory");
        std::wstring cmd = quoteArg(r.exePath); for (const auto& a : args) { cmd.push_back(L' '); cmd += quoteArg(a); }

        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        HANDLE hOutR = nullptr, hOutW = nullptr, hErrR = nullptr, hErrW = nullptr, hInR = nullptr, hInW = nullptr;
        if (!CreatePipe(&hOutR, &hOutW, &sa, 0) || !CreatePipe(&hErrR, &hErrW, &sa, 0) || !CreatePipe(&hInR, &hInW, &sa, 0)) {
            for (HANDLE h : {hOutR, hOutW, hErrR, hErrW, hInR, hInW}) if (h) CloseHandle(h);
            removeExclusiveScratchDir(scratch); return fail("Failed creating agent process pipes");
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
            removeExclusiveScratchDir(scratch); return fail("Failed configuring isolated process handle list");
        }

        STARTUPINFOEXW si{}; si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; si.StartupInfo.wShowWindow = SW_HIDE;
        si.StartupInfo.hStdOutput = hOutW; si.StartupInfo.hStdError = hErrW; si.StartupInfo.hStdInput = hInR; si.lpAttributeList = attrList;
        PROCESS_INFORMATION pi{};
        BOOL ok = CreateProcessW(r.exePath.c_str(), cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, scratch.c_str(), &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(attrList); CloseHandle(hOutW); CloseHandle(hErrW); CloseHandle(hInR);
        if (!ok) { CloseHandle(hOutR); CloseHandle(hErrR); CloseHandle(hInW); removeExclusiveScratchDir(scratch); return fail("Failed launching local CLI agent process"); }

        HANDLE hJobObj = CreateJobObjectW(nullptr, nullptr);
        bool jobBound = false;
        if (hJobObj) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{}; jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            jobBound = SetInformationJobObject(hJobObj, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli)) && AssignProcessToJobObject(hJobObj, pi.hProcess);
        }
        if (!jobBound) {
            TerminateProcess(pi.hProcess, 1); if (hJobObj) CloseHandle(hJobObj);
            CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(hOutR); CloseHandle(hErrR); CloseHandle(hInW);
            removeExclusiveScratchDir(scratch); return fail("Failed isolating CLI agent inside Windows Job Object");
        }
        { std::lock_guard<std::mutex> lk(job->handleMu); job->hJob = hJobObj; }
        if (job->cancelled.load()) TerminateJobObject(hJobObj, 1);
        else if (ResumeThread(pi.hThread) == (DWORD)-1) {
            TerminateJobObject(hJobObj, 1);
            { std::lock_guard<std::mutex> lk(job->handleMu); job->hJob = nullptr; }
            CloseHandle(hJobObj); CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(hOutR); CloseHandle(hErrR); CloseHandle(hInW);
            removeExclusiveScratchDir(scratch); return fail("Failed resuming CLI agent thread");
        }
        if (!g_shuttingDown.load()) { Json ev = Json::object(); ev["jobId"] = job->jobId; ev["kind"] = "started"; emit(ev); }

        CliStreamState st; std::string errBuf; std::atomic<bool> outTrunc{false};
        std::thread tIn([hInW, prompt]() {
            for (size_t off = 0; off < prompt.size(); ) {
                DWORD wr = 0, ch = (DWORD)std::min<size_t>(prompt.size() - off, 16384);
                if (!WriteFile(hInW, prompt.data() + off, ch, &wr, nullptr) || wr == 0) break;
                off += wr;
            }
            CloseHandle(hInW);
        });
        std::thread tErr([hErrR, &errBuf]() {
            char b[4096]; DWORD n = 0;
            while (ReadFile(hErrR, b, sizeof(b), &n, nullptr) && n > 0) if (errBuf.size() < 65536) errBuf.append(b, n);
            CloseHandle(hErrR);
        });
        std::thread tOut([hOutR, &cliId, &st, &outTrunc, &job, &emit]() {
            char b[4096]; DWORD n = 0; std::string lb; size_t tot = 0;
            while (ReadFile(hOutR, b, sizeof(b), &n, nullptr) && n > 0) {
                if ((tot += n) > 4 * 1024 * 1024) { outTrunc.store(true); break; }
                lb.append(b, n);
                for (size_t nl; (nl = lb.find('\n')) != std::string::npos; ) {
                    std::string ln = lb.substr(0, nl); lb.erase(0, nl + 1);
                    if (!job->cancelled.load() && !g_shuttingDown.load()) parseCliJsonLine(cliId, ln, st, job->jobId, emit);
                }
            }
            if (!lb.empty() && !job->cancelled.load() && !outTrunc.load() && !g_shuttingDown.load()) parseCliJsonLine(cliId, lb, st, job->jobId, emit);
            CloseHandle(hOutR);
        });

        DWORD wr = WaitForSingleObject(pi.hProcess, 180000);
        if (wr == WAIT_TIMEOUT || job->cancelled.load() || outTrunc.load()) { TerminateJobObject(hJobObj, 1); WaitForSingleObject(pi.hProcess, 2000); }
        DWORD code = 1; GetExitCodeProcess(pi.hProcess, &code);
        { std::lock_guard<std::mutex> lk(job->handleMu); job->hJob = nullptr; }
        TerminateJobObject(hJobObj, 1); CloseHandle(hJobObj); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
        tIn.join(); tOut.join(); tErr.join(); removeExclusiveScratchDir(scratch);

        if (job->cancelled.load()) emitTerminal(job, emit, "cancelled");
        else if (wr == WAIT_TIMEOUT) emitTerminal(job, emit, "error", "CLI agent timed out after 180 seconds");
        else if (outTrunc.load()) emitTerminal(job, emit, "error", "CLI agent output exceeded 4 MiB limit and was truncated");
        else if (st.sawTurnFailed) emitTerminal(job, emit, "error", st.turnError.empty() ? "CLI agent reported a turn error" : st.turnError.substr(0, 600));
        else if (code != 0) { std::string m = trimLine(errBuf); emitTerminal(job, emit, "error", (m.empty() ? (cliId + " exited with code " + std::to_string(code)) : m).substr(0, 600)); }
        else if (st.accumulated.empty()) emitTerminal(job, emit, "error", "CLI agent returned an empty response");
        else emitTerminal(job, emit, "done", st.accumulated);
        unregisterJob(job->jobId, job.get());
    });
    if (!launched) { unregisterJob(job->jobId, job.get()); res["error"] = "Application is shutting down"; return res; }
    res["ok"] = true; res["jobId"] = jobId; return res;
}

Json agentStartHttpJob(const std::string& jobId, const std::string& provider, const std::string&,
                       const std::string& baseUrl, const std::string& model, const std::string& systemPrompt,
                       const std::string& userPrompt, double temperature, int maxTokens,
                       const std::string& reasoningEffort, AgentEventEmitter emit) {
    Json res = Json::object(); res["ok"] = false;
    if (g_shuttingDown.load()) { res["error"] = "Application is shutting down"; return res; }
    if (!isSafeModelName(model)) { res["error"] = "Invalid model identifier"; return res; }

    std::string endpointBase, derivedProfile;
    if (provider == "openai") { endpointBase = "https://api.openai.com/v1"; derivedProfile = "openai"; }
    else if (provider == "anthropic") { endpointBase = "https://api.anthropic.com"; derivedProfile = "anthropic"; }
    else if (provider == "gemini_api") { endpointBase = "https://generativelanguage.googleapis.com"; derivedProfile = "gemini_api"; }
    else if (provider == "deepseek") { endpointBase = "https://api.deepseek.com/v1"; derivedProfile = "deepseek"; }
    else if (provider == "qwen") { endpointBase = "https://dashscope.aliyuncs.com/compatible-mode/v1"; derivedProfile = "qwen"; }
    else if (provider == "kimi") { endpointBase = "https://api.moonshot.cn/v1"; derivedProfile = "kimi"; }
    else if (provider == "glm") { endpointBase = "https://open.bigmodel.cn/api/paas/v4"; derivedProfile = "glm"; }
    else if (provider == "ollama") { endpointBase = baseUrl.empty() ? "http://127.0.0.1:11434" : baseUrl; }
    else if (provider == "openai_compat") { endpointBase = baseUrl; derivedProfile = "openai_compat"; }
    else { res["error"] = "Unsupported provider: " + provider; return res; }

    ParsedUrl url = parseProviderUrl(endpointBase);
    if (!url.ok) { res["error"] = "Invalid provider URL (remote endpoints must use HTTPS)"; return res; }
    if (provider == "ollama" && !url.isLoopback) { res["error"] = "Ollama endpoint must be a local loopback address"; return res; }

    std::string apiKey;
    if (!derivedProfile.empty()) {
        std::string cerr;
        if (!credStoreGetInternal(derivedProfile, url.canonicalOrigin, apiKey, cerr)) {
            if (!apiKey.empty()) { SecureZeroMemory(apiKey.data(), apiKey.size()); apiKey.clear(); }
            if (provider != "openai_compat" || !url.isLoopback) { res["error"] = cerr.empty() ? ("API key not configured for " + provider) : cerr; return res; }
        }
    }

    auto job = std::make_shared<AgentJob>(); job->jobId = jobId; registerJob(job);
    bool launched = launchManagedWorker([job, provider, url, model, systemPrompt, userPrompt, temperature, maxTokens, reasoningEffort, apiKey = std::move(apiKey), emit = std::move(emit)]() mutable {
        ScopedZero<std::string> wipeKey(apiKey);
        std::wstring reqPath, headers = L"Content-Type: application/json\r\nAccept: text/event-stream, application/json\r\n", keyW = apiKey.empty() ? L"" : utf8ToWide(apiKey);
        ScopedZero<std::wstring> wipeHeaders(headers), wipeKeyW(keyW);
        Json body = Json::object();
        int clampedMax = std::max(256, std::min(maxTokens > 0 ? maxTokens : 4096, 16384));

        bool isOpenAiStyle = (provider == "openai" || provider == "openai_compat" || provider == "deepseek" || provider == "qwen" || provider == "kimi" || provider == "glm");
        if (isOpenAiStyle) {
            reqPath = url.basePath + L"/chat/completions";
            if (!keyW.empty()) { headers += L"Authorization: Bearer "; headers += keyW; headers += L"\r\n"; }
            body["model"] = model; body["stream"] = true;
            std::string lm = model; std::transform(lm.begin(), lm.end(), lm.begin(), [](unsigned char c) { return (char)((c >= 'A' && c <= 'Z') ? (c - 'A' + 'a') : c); });
            bool modernOpenAi = (provider == "openai") && (lm.rfind("gpt-5", 0) == 0 || lm.rfind("gpt-6", 0) == 0 || lm.rfind("o1", 0) == 0 || lm.rfind("o3", 0) == 0 || lm.rfind("o4", 0) == 0);
            bool noTempReasoner = (provider == "deepseek" && lm.find("reasoner") != std::string::npos);
            if (modernOpenAi) {
                body["max_completion_tokens"] = clampedMax;
                if (isSafeEffortName(reasoningEffort)) body["reasoning_effort"] = reasoningEffort;
            }
            else if (noTempReasoner) body["max_tokens"] = clampedMax;
            else { body["temperature"] = temperature; body["max_tokens"] = clampedMax; }
            body["messages"] = buildChatMessages(systemPrompt, userPrompt);
        } else if (provider == "anthropic") {
            reqPath = url.basePath + L"/v1/messages";
            headers += L"x-api-key: "; headers += keyW; headers += L"\r\nanthropic-version: 2023-06-01\r\n";
            body["model"] = model; body["stream"] = true; body["max_tokens"] = clampedMax; body["temperature"] = temperature;
            if (!systemPrompt.empty()) body["system"] = systemPrompt;
            body["messages"] = buildChatMessages("", userPrompt);
        } else if (provider == "gemini_api") {
            reqPath = url.basePath + L"/v1beta/models/" + utf8ToWide(model) + L":streamGenerateContent?alt=sse";
            headers += L"x-goog-api-key: "; headers += keyW; headers += L"\r\n";
            auto mkParts = [](const std::string& t) { Json arr = Json::array(), p = Json::object(); p["text"] = t; arr.arr.push_back(std::move(p)); return arr; };
            if (!systemPrompt.empty()) { Json si = Json::object(); si["parts"] = mkParts(systemPrompt); body["systemInstruction"] = std::move(si); }
            Json cs = Json::array(), c0 = Json::object(), gc = Json::object();
            c0["role"] = "user"; c0["parts"] = mkParts(userPrompt); cs.arr.push_back(std::move(c0));
            body["contents"] = std::move(cs); gc["temperature"] = temperature; gc["maxOutputTokens"] = clampedMax; body["generationConfig"] = std::move(gc);
        } else {
            reqPath = url.basePath + L"/api/chat";
            body["model"] = model; body["stream"] = true; body["messages"] = buildChatMessages(systemPrompt, userPrompt);
        }
        if (!keyW.empty()) { SecureZeroMemory(keyW.data(), keyW.size() * sizeof(wchar_t)); keyW.clear(); }
        if (!apiKey.empty()) { SecureZeroMemory(apiKey.data(), apiKey.size()); apiKey.clear(); }

        std::string payload = body.dump();
        HINTERNET hSess = WinHttpOpen(TEXLINE_VERSION_UA_WSTR, url.isLoopback ? WINHTTP_ACCESS_TYPE_NO_PROXY : WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!hSess) { emitTerminal(job, emit, "error", "WinHttpOpen failed"); unregisterJob(job->jobId, job.get()); return; }
        WinHttpSetTimeouts(hSess, 10000, 10000, 15000, 120000);
        HINTERNET hConn = WinHttpConnect(hSess, url.host.c_str(), (INTERNET_PORT)url.port, 0);
        if (!hConn) { WinHttpCloseHandle(hSess); emitTerminal(job, emit, "error", "Failed connecting to provider host"); unregisterJob(job->jobId, job.get()); return; }
        HINTERNET hReq = WinHttpOpenRequest(hConn, L"POST", reqPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, url.https ? WINHTTP_FLAG_SECURE : 0);
        if (!hReq) { WinHttpCloseHandle(hConn); WinHttpCloseHandle(hSess); emitTerminal(job, emit, "error", "WinHttpOpenRequest failed"); unregisterJob(job->jobId, job.get()); return; }
        DWORD redir = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(hReq, WINHTTP_OPTION_REDIRECT_POLICY, &redir, sizeof(redir));
        WinHttpAddRequestHeaders(hReq, headers.c_str(), (DWORD)headers.size(), WINHTTP_ADDREQ_FLAG_ADD);
        SecureZeroMemory(headers.data(), headers.size() * sizeof(wchar_t)); headers.clear();
        {
            std::lock_guard<std::mutex> lk(job->handleMu);
            if (job->cancelled.load()) { WinHttpCloseHandle(hReq); WinHttpCloseHandle(hConn); WinHttpCloseHandle(hSess); emitTerminal(job, emit, "cancelled"); unregisterJob(job->jobId, job.get()); return; }
            job->hReq = hReq;
        }
        if (!g_shuttingDown.load()) { Json ev = Json::object(); ev["jobId"] = job->jobId; ev["kind"] = "started"; emit(ev); }

        auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(180);
        bool timedOut = false, sawDone = false, sawAbnormal = false, readErr = false, bodyTrunc = false;
        BOOL sent = WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0, (LPVOID)payload.data(), (DWORD)payload.size(), (DWORD)payload.size(), 0);
        if (!sent && !job->cancelled.load() && GetLastError() == ERROR_WINHTTP_TIMEOUT) timedOut = true;
        BOOL recvd = FALSE;
        if (sent && !job->cancelled.load()) {
            recvd = WinHttpReceiveResponse(hReq, nullptr);
            if (!recvd && !job->cancelled.load() && GetLastError() == ERROR_WINHTTP_TIMEOUT) timedOut = true;
        }
        DWORD sc = 0, scSz = sizeof(sc);
        if (recvd) WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &sc, &scSz, WINHTTP_NO_HEADER_INDEX);

        std::string acc, rawErr, lineBuf, abnormalReason;
        auto delta = [&](const std::string& txt) {
            if (txt.empty() || job->cancelled.load() || g_shuttingDown.load()) return;
            acc += txt; Json ev = Json::object(); ev["jobId"] = job->jobId; ev["kind"] = "delta"; ev["text"] = txt; emit(ev);
        };
        auto processLine = [&](const std::string& ln) {
            std::string t = trimLine(ln); if (t.empty()) return;
            if (provider == "ollama") {
                Json j; if (!Json::parse(t, j) || j.type != Json::Object) return;
                if (j.get("message") && j.get("message")->get("content")) delta(j.get("message")->get("content")->asString());
                if (j.get("done") && j.get("done")->asBool()) {
                    std::string dr = j.get("done_reason") ? j.get("done_reason")->asString() : "";
                    if (!dr.empty() && dr != "stop") { sawAbnormal = true; abnormalReason = "Ollama stopped early (" + dr + ")"; } else sawDone = true;
                }
                return;
            }
            if (t.rfind("data:", 0) != 0) return;
            std::string ds = trimLine(t.substr(5)); if (ds == "[DONE]") { sawDone = true; return; }
            Json j; if (!Json::parse(ds, j) || j.type != Json::Object) return;
            if (isOpenAiStyle) {
                if (const Json* ch = j.get("choices"); ch && ch->type == Json::Array && !ch->arr.empty()) {
                    if (const Json* d = ch->arr[0].get("delta"); d && d->get("content") && d->get("content")->type == Json::String) delta(d->get("content")->asString());
                    if (const Json* f = ch->arr[0].get("finish_reason"); f && f->type == Json::String && !f->asString().empty()) {
                        if (f->asString() == "stop") sawDone = true; else { sawAbnormal = true; abnormalReason = "Response truncated or filtered (finish_reason=" + f->asString() + ")"; }
                    }
                }
            } else if (provider == "anthropic") {
                std::string tp = j.get("type") ? j.get("type")->asString() : "";
                if (tp == "content_block_delta" && j.get("delta") && j.get("delta")->get("text")) delta(j.get("delta")->get("text")->asString());
                else if (tp == "message_delta" && j.get("delta") && j.get("delta")->get("stop_reason") && j.get("delta")->get("stop_reason")->type == Json::String) {
                    std::string sr = j.get("delta")->get("stop_reason")->asString();
                    if (!sr.empty() && sr != "end_turn" && sr != "stop_sequence") { sawAbnormal = true; abnormalReason = "Response truncated or refused (stop_reason=" + sr + ")"; }
                } else if (tp == "message_stop") sawDone = true;
            } else if (provider == "gemini_api") {
                if (const Json* cs = j.get("candidates"); cs && cs->type == Json::Array && !cs->arr.empty()) {
                    if (const Json* ct = cs->arr[0].get("content"); ct && ct->get("parts") && ct->get("parts")->type == Json::Array)
                        for (const auto& pt : ct->get("parts")->arr) if (pt.get("text") && pt.get("text")->type == Json::String) delta(pt.get("text")->asString());
                    if (const Json* fr = cs->arr[0].get("finishReason"); fr && fr->type == Json::String && !fr->asString().empty() && fr->asString() != "FINISH_REASON_UNSPECIFIED") {
                        if (fr->asString() == "STOP") sawDone = true; else { sawAbnormal = true; abnormalReason = "Response incomplete (finishReason=" + fr->asString() + ")"; }
                    }
                }
            }
        };

        if (recvd) {
            char chunk[4096]; DWORD rd = 0; size_t tot = 0;
            while (!job->cancelled.load()) {
                if (std::chrono::steady_clock::now() >= deadline) { timedOut = true; break; }
                if (!WinHttpReadData(hReq, chunk, sizeof(chunk), &rd)) { if (GetLastError() == ERROR_WINHTTP_TIMEOUT) timedOut = true; else readErr = true; break; }
                if (rd == 0) break;
                if ((tot += rd) > 4 * 1024 * 1024) { bodyTrunc = true; break; }
                if (sc < 200 || sc >= 300) { if (rawErr.size() < 4096) rawErr.append(chunk, rd); }
                else {
                    lineBuf.append(chunk, rd);
                    for (size_t nl; (nl = lineBuf.find('\n')) != std::string::npos; ) { std::string ln = lineBuf.substr(0, nl); lineBuf.erase(0, nl + 1); processLine(ln); }
                }
            }
            if (!lineBuf.empty() && !readErr && !bodyTrunc && !timedOut && sc >= 200 && sc < 300) processLine(lineBuf);
        }
        {
            HINTERNET closeReq = nullptr;
            { std::lock_guard<std::mutex> lk(job->handleMu); closeReq = job->hReq; job->hReq = nullptr; }
            if (closeReq) WinHttpCloseHandle(closeReq);
        }
        WinHttpCloseHandle(hConn); WinHttpCloseHandle(hSess);

        if (job->cancelled.load()) emitTerminal(job, emit, "cancelled");
        else if (timedOut) emitTerminal(job, emit, "error", "Network request timed out");
        else if (!recvd) emitTerminal(job, emit, "error", "Network request failed");
        else if (sc < 200 || sc >= 300) emitTerminal(job, emit, "error", "HTTP " + std::to_string(sc) + (rawErr.empty() ? "" : (": " + trimLine(rawErr).substr(0, 320))));
        else if (bodyTrunc) emitTerminal(job, emit, "error", "Provider response exceeded 4 MiB limit and was truncated");
        else if (sawAbnormal) emitTerminal(job, emit, "error", abnormalReason.empty() ? "Provider stopped response early" : abnormalReason);
        else if (readErr || !sawDone) emitTerminal(job, emit, "error", "Provider stream interrupted before completion");
        else if (acc.empty()) emitTerminal(job, emit, "error", "Provider returned an empty stream");
        else emitTerminal(job, emit, "done", acc);
        unregisterJob(job->jobId, job.get());
    });
    if (!launched) { unregisterJob(job->jobId, job.get()); res["error"] = "Application is shutting down"; return res; }
    res["ok"] = true; res["jobId"] = jobId; return res;
}

Json agentCancelJob(const std::string& jobId) {
    Json res = Json::object(); std::shared_ptr<AgentJob> job;
    { std::lock_guard<std::mutex> lk(g_jobsMu); if (auto it = g_jobs.find(jobId); it != g_jobs.end()) job = it->second; }
    if (job) job->cancelNow();
    res["ok"] = (bool)job; return res;
}

void agentShutdownAll() {
    g_shuttingDown.store(true);
    std::vector<std::shared_ptr<AgentJob>> jobs;
    { std::lock_guard<std::mutex> lk(g_jobsMu); for (auto& kv : g_jobs) jobs.push_back(kv.second); g_jobs.clear(); }
    for (auto& j : jobs) j->cancelNow();
    std::vector<ManagedWorker> ws;
    { std::lock_guard<std::mutex> lk(g_workersMu); ws.swap(g_workers); }
    for (auto& w : ws) if (w.th.joinable()) w.th.join();
}

} // namespace texline
