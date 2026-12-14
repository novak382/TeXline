#pragma once
#include "json.h"
#include <atomic>
#include <functional>
#include <mutex>
#include <thread>

namespace texline {

struct TexToolchain { std::wstring binDir, pdflatex, xelatex, lualatex, latexmk, synctex, bibtex, biber; };
struct Diagnostic { std::string file; int line = 0; std::string severity, message; };
struct CompileResult {
    bool ok = false, cancelled = false, wroteBack = false;
    int exitCode = -1, passes = 1;
    int64_t durationMs = 0;
    std::string engine, rootPath, pdfPath, localPdfPath, syncPdfPath, cacheDir, log, bibTool;
    std::vector<Diagnostic> diagnostics;
};

TexToolchain discoverTexToolchain();
void detectRootAndEngine(const std::wstring& activeFile, const std::string& requestedEngine, std::wstring& outRootFile, std::string& outEngine);
std::vector<Diagnostic> parseTexDiagnostics(const std::string& log, const std::string& defaultFile);
bool isRedirectingReparsePointW(const std::wstring& path);
std::wstring resolveBuildCacheDirW(const std::wstring& workDir, const std::wstring& userDataDir, bool isolateLocalCache);
std::wstring resolveSyncHistoryDirW(const std::wstring& workDir, const std::wstring& userDataDir);
bool copyFileAtomicWithRetry(const std::wstring& srcPath, const std::wstring& dstPath, std::string* outError = nullptr);
Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath);
Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y, const std::wstring& fallbackDocDir = L"");
Json readAuxGroupTexts(const std::wstring& pdfPath, const std::wstring& docDir, const std::wstring& userDataDir);

class CompileManager {
public:
    ~CompileManager();
    bool startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine, bool writeBackToDocDir,
                      const std::wstring& userDataDir, bool isolateLocalCache, bool includeSynctex,
                      std::function<void(const std::string& chunk)> onLogChunk, std::function<void(const CompileResult& result)> onDone,
                      std::function<void(const std::string& phase)> onPhase = nullptr,
                      std::function<bool(const std::wstring& workDir)> checkSyncDir = nullptr);
    void stopCompile();
    bool isRunning() const { return m_running.load(); }
private:
    bool runStep(const std::wstring& cmdLine, const std::wstring& workDir, const std::vector<wchar_t>* envBlock,
                 std::string& outLog, DWORD& outExitCode, const std::function<void(const std::string&)>& onLogChunk);
    std::mutex m_mutex;
    std::atomic<bool> m_running{false}, m_cancelRequested{false};
    HANDLE m_activeJob = nullptr;
    std::thread m_worker;
};

} // namespace texline
