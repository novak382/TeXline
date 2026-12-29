#pragma once
#include "json.h"
#include <memory>
#include <atomic>
#include <functional>
#include <mutex>
#include <string_view>
#include <thread>

namespace texline {

struct TexToolchain {
    std::wstring binDir, pdflatex, xelatex, lualatex, latexmk, synctex, bibtex, biber;
    bool trialXeTeX = false;
};
bool trialEngineAvailable();
struct Diagnostic { std::string file; int line = 0; std::string severity, message; };
struct CompilePhaseEvent {
    std::string phase;    // Canonical UI phase: "pass1" | "bib" | "pass2" | "sync"
    std::string rawPhase; // Legacy compile.state phase: "tex1" | "bibtex" | "biber" | "tex2" | ... | "sync"
    std::string tool;     // Active tool: "xelatex" | "pdflatex" | "lualatex" | "latexmk" | "bibtex" | "biber" | "synctex"
    std::string engine;   // Resolved compile engine
    int pass = 1;         // 1-based TeX pass counter
};
struct CompileResult {
    std::string trialBackend;
    std::string trialBibBackend;
    int64_t trialCheckMs = 0, texProcessMs = 0;
    bool ok = false, cancelled = false, wroteBack = false;
    int exitCode = -1, passes = 1;
    int64_t durationMs = 0;
    std::string engine, rootPath, pdfPath, localPdfPath, syncPdfPath, cacheDir, log, bibTool;
    std::vector<Diagnostic> diagnostics;
};

TexToolchain discoverTexToolchain();
std::vector<wchar_t> texBuildEnvironment(const std::wstring& exe, const std::wstring& profile, bool restricted = false);
void detectRootAndEngine(const std::wstring& activeFile, const std::string& requestedEngine, std::wstring& outRootFile, std::string& outEngine,
                         const std::wstring& approvedWorkspaceDir = {});
std::vector<Diagnostic> parseTexDiagnostics(const std::string& log, const std::string& defaultFile);
bool detectLatexmkPhaseFromLine(std::string_view line, int& ioTexPass, CompilePhaseEvent& outEv);
bool isRedirectingReparsePointAttrW(const std::wstring& path, DWORD fileAttrs);
bool isRedirectingReparsePointW(const std::wstring& path);
bool readFileBytesFastW(const std::wstring& path, std::string& out, size_t maxBytes, bool rejectReparse = false);
std::wstring resolveBuildCacheDirW(const std::wstring& workDir, const std::wstring& userDataDir, bool isolateLocalCache);
std::wstring resolveSyncHistoryDirW(const std::wstring& workDir, const std::wstring& userDataDir);
bool copyFileAtomicWithRetry(const std::wstring& srcPath, const std::wstring& dstPath, std::string* outError = nullptr);
Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath, const std::wstring& userDataDir = L"");
Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y, const std::wstring& fallbackDocDir = L"", const std::wstring& userDataDir = L"");
Json readAuxGroupTexts(const std::wstring& pdfPath, const std::wstring& docDir, const std::wstring& userDataDir);

struct TexStartup;
class PreviewManager {
public:
    using Emit = std::function<void(const std::string&, const Json&)>;
    PreviewManager();
    ~PreviewManager();
    Json prepare(const TexToolchain&, const std::wstring& root, const std::wstring& userDataDir,
                 bool isolated, const Json& params, Emit emit);
    Json request(const Json& params);
    void cancel(bool release);
    std::shared_ptr<TexStartup> beginCompile();
    bool allowsPdf(const std::wstring& path);
private:
    struct State;
    std::unique_ptr<State> state;
};

// Empty stem reserves the entire cache for cleanup. Never block a UI or RPC thread.
class BuildLease {
public:
    explicit BuildLease(const std::wstring& directory, const std::wstring& stem = {});
    ~BuildLease();
    BuildLease(const BuildLease&) = delete;
    BuildLease& operator=(const BuildLease&) = delete;
    explicit operator bool() const { return held; }
private:
    std::wstring dir, output;
    bool held = false;
};

class CompileManager {
public:
    ~CompileManager();
    bool startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine, bool writeBackToDocDir,
                      const std::wstring& userDataDir, bool isolateLocalCache, bool includeSynctex,
                      std::function<void(const std::string& chunk)> onLogChunk, std::function<void(const CompileResult& result)> onDone,
                      std::function<void(const CompilePhaseEvent& phase)> onPhase = nullptr,
                      std::function<bool(const std::wstring& workDir)> checkSyncDir = nullptr,
                      bool companion = false, const std::wstring& approvedWorkspaceDir = {},
                      std::shared_ptr<TexStartup> startup = {});
    void stopCompile();
    bool isRunning() const { return m_running.load(); }
private:
    bool runStep(const std::wstring& cmdLine, const std::wstring& workDir, const std::vector<wchar_t>* envBlock,
                 std::string& outLog, DWORD& outExitCode, const std::function<void(const std::string&)>& onLogChunk,
                 const std::function<void(std::string_view)>& onLogLine = nullptr);
    bool collectStep(HANDLE job, HANDLE reader, HANDLE process, std::string& log, DWORD& code,
                     const std::function<void(const std::string&)>& chunk,
                     const std::function<void(std::string_view)>& line = nullptr);
    std::mutex m_mutex;
    std::atomic<bool> m_running{false}, m_cancelRequested{false};
    HANDLE m_activeJob = nullptr;
    std::thread m_worker;
};

} // namespace texline
