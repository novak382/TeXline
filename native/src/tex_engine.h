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
    bool ok = false, cancelled = false;
    int exitCode = -1, passes = 1;
    int64_t durationMs = 0;
    std::string engine, rootPath, pdfPath, log, bibTool;
    std::vector<Diagnostic> diagnostics;
};

TexToolchain discoverTexToolchain();
void detectRootAndEngine(const std::wstring& activeFile, const std::string& requestedEngine, std::wstring& outRootFile, std::string& outEngine);
Json runSynctexForward(const TexToolchain& tc, const std::wstring& texPath, int line, int col, const std::wstring& pdfPath);
Json runSynctexInverse(const TexToolchain& tc, const std::wstring& pdfPath, int page, double x, double y);

class CompileManager {
public:
    ~CompileManager();
    bool startCompile(const TexToolchain& tc, const std::wstring& activeFile, const std::string& requestedEngine, bool writeBackToDocDir,
                      std::function<void(const std::string& chunk)> onLogChunk, std::function<void(const CompileResult& result)> onDone,
                      std::function<void(const std::string& phase)> onPhase = nullptr);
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
