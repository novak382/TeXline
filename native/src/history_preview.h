#pragma once
#include "extra_ops.h"
#include <algorithm>
#include <filesystem>
#include <memory>
#include <mutex>

namespace texline {

// One disposable local build per editor. The WebView reads the PDF directly
// via the existing no-store resource handler while this ticket is alive.
class HistoryPreview {
    using Path = std::filesystem::path;
    Path output;
    HANDLE stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);

    static bool plainPath(const Path& path) {
        if (!path.is_absolute() || path.root_name().wstring().size() != 2) return false;
        auto part = path.root_path();
        for (const auto& segment : path.relative_path()) {
            if (segment == L".." || segment == L".") return false;
            part /= segment;
            if (isRedirectingReparsePointW(part.wstring())) return false;
        }
        return true;
    }

    static Json fail(const char* error) {
        Json out = Json::object();
        out["ok"] = false;
        out["error"] = error;
        return out;
    }

    // The process runs *inside* the disposable directory. The project is
    // only a search path for current inputs, never the working directory.
    static std::vector<wchar_t> environment(const std::wstring& exe, const Path& project,
                                             const std::wstring& profile) {
        const auto inherited = texBuildEnvironment(exe, profile, true);
        std::vector<std::wstring> vars;
        std::wstring inputs = L"TEXINPUTS=.;" + project.generic_wstring() + L";";
        for (auto pos = inherited.data(); pos && *pos; pos += wcslen(pos) + 1) {
            if (!_wcsnicmp(pos, L"TEXINPUTS=", 10)) inputs += pos + 10;
            else if (_wcsnicmp(pos, L"TEXMFOUTPUT=", 12) && _wcsnicmp(pos, L"TEXMF_OUTPUT_DIRECTORY=", 23)
                     && _wcsnicmp(pos, L"openout_any.", 12) && _wcsnicmp(pos, L"openin_any.", 11)
                     && _wcsnicmp(pos, L"openin_any=", 11)) vars.emplace_back(pos);
        }
        vars.emplace_back(L"openin_any=p");
        vars.push_back(std::move(inputs));
        std::sort(vars.begin(), vars.end(), [](const auto& a, const auto& b) {
            return _wcsicmp(a.c_str(), b.c_str()) < 0;
        });
        std::vector<wchar_t> result;
        for (const auto& entry : vars) result.insert(result.end(), entry.c_str(), entry.c_str() + entry.size() + 1);
        result.push_back(0);
        return result;
    }

public:
    const std::string ticket;
    explicit HistoryPreview(std::string id) : ticket(std::move(id)) {}
    HistoryPreview(const HistoryPreview&) = delete;
    HistoryPreview& operator=(const HistoryPreview&) = delete;
    bool cancelled() const { return !stop || WaitForSingleObject(stop, 0) != WAIT_TIMEOUT; }
    void cancel() { if (stop) SetEvent(stop); }
    ~HistoryPreview() {
        if (stop) CloseHandle(stop);
        if (output.empty()) return;
        try {
            // Do not recurse through entries supplied by a document.
            if (!plainPath(output)) return;
            std::error_code ec;
            for (std::filesystem::directory_iterator it(output, ec), end; !ec && it != end; it.increment(ec)) {
                DeleteFileW(it->path().c_str());
            }
            RemoveDirectoryW(output.c_str());
        } catch (...) {}
    }

    Json render(const TexToolchain& tc, const std::wstring& profile, const std::wstring& file,
                const std::string& source, const std::string& engine) try {
        static std::mutex singleBuild;
        std::lock_guard guard(singleBuild);
        if (cancelled()) return fail("cancelled");
        const auto& exe = engine == "pdflatex" ? tc.pdflatex : tc.xelatex;
        if (exe.empty() || !Path(exe).is_absolute() || profile.empty() ||
            (engine != "pdflatex" && engine != "xelatex") || source.empty() || source.size() > 8 * 1024 * 1024 ||
            file.find(L'\0') != file.npos || file.find_first_of(L";$!{}") != file.npos) return fail("unavailable");
        const Path src(file), parent = Path(profile) / L".texline-cache";
        std::error_code ec;
        if (!plainPath(src) || !plainPath(parent) || _wcsicmp(src.extension().c_str(), L".tex") ||
            !std::filesystem::is_regular_file(src, ec)) return fail("unavailable");
        std::filesystem::create_directories(parent, ec);
        GUID guid{};
        wchar_t name[42]{};
        if (ec || FAILED(CoCreateGuid(&guid)) || !StringFromGUID2(guid, name, 42)) return fail("unavailable");
        const Path path = parent / (std::wstring(L"history-") + name);
        if (!CreateDirectoryW(path.c_str(), nullptr)) return fail("unavailable");
        output = path;
        std::string error;
        if (!plainPath(output) || !writeFileUtf8Atomic((output / L"snapshot.tex").wstring(), source, error, false, true))
            return fail("unavailable");
        const auto env = environment(exe, src.parent_path(), profile);
        const std::vector<std::wstring> args{L"-no-shell-escape", L"-no-parse-first-line", L"-halt-on-error",
                                             L"-interaction=nonstopmode", L"-synctex=0", L"snapshot.tex"};
        bool unresolved = false;
        for (int pass = 0; pass < 3; ++pass) {
            if (cancelled()) return fail("cancelled");
            auto proc = runProcessArgs(exe, args, output.wstring(), "", 45000, env, stop);
            if (cancelled()) return fail("cancelled");
            if (!proc.get("ok")->asBool()) return fail("compile_failed");
            auto log = proc.get("stdout")->asString();
            // Legacy Windows paths can make the console stream non-UTF-8.
            // TeX's rerun warnings are ASCII even in a local-codepage log.
            if (log.empty()) readFileBytesFastW((output / L"snapshot.log").wstring(), log, 4 * 1024 * 1024, true);
            const bool again = log.find("Rerun to get") != log.npos || log.find("Please rerun") != log.npos;
            unresolved = again || log.find("undefined references") != log.npos ||
                         log.find("undefined citations") != log.npos || log.find("(re)run Biber") != log.npos;
            if (!again && (!unresolved || pass > 0)) break;
        }
        const auto pdf = output / L"snapshot.pdf";
        if (!plainPath(pdf) || !std::filesystem::is_regular_file(pdf, ec) ||
            std::filesystem::file_size(pdf, ec) > 64 * 1024 * 1024) return fail("compile_failed");
        Json out = Json::object();
        out["ok"] = true;
        out["pdfPath"] = wideToUtf8(pdf.wstring());
        out["unresolved"] = unresolved;
        return out;
    } catch (...) { return fail("compile_failed"); }
};

} // namespace texline
