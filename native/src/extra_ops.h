#pragma once
#include "json.h"
#include "tex_engine.h"
#include <string>
#include <vector>

namespace texline {

Json runProcessArgs(const std::wstring& exePath, const std::vector<std::wstring>& args,
                    const std::wstring& workDir, const std::string& stdinData = "", DWORD timeoutMs = 20000,
                    const std::vector<wchar_t>& environment = {}, HANDLE cancelEvent = nullptr);
Json diagnoseEnvironment(const TexToolchain& tc);
Json formatLatexDocument(const TexToolchain& tc, const std::wstring& workDir, const std::string& content, int indentWidth,
                         const std::wstring& userDataDir = L"", bool isolateCache = false);
Json compileTempTexToPdf(const TexToolchain& tc, const std::wstring& workDir, const std::string& texSource,
                         const std::string& engine, const std::string& jobTag, const std::string& baseName = "preview",
                         const std::wstring& userDataDir = L"", bool isolateCache = false);
Json copyAssetToFigures(const std::wstring& docDir, const std::wstring& srcFile);
Json saveClipboardImageToFigures(const std::wstring& docDir, const std::string& base64Data, const std::string& ext);
Json listFigureFiles(const std::wstring& docDir);
Json cleanTexCache(const std::wstring& docDir, const std::wstring& userDataDir = L"");
Json runLatexDiffBuild(const TexToolchain& tc, const std::wstring& workDir, const std::wstring& newPath,
                       const std::wstring& oldPath, const std::string& gitRef, const std::string& engine,
                       const std::wstring& userDataDir = L"", bool isolateCache = false, bool en = false);
Json showPickImagesDialog(HWND owner, bool en = false);
Json showPickFolderDialog(HWND owner, const std::wstring& title, bool en = false);
Json projectCreateFile(const std::wstring& path, const std::string& content);
Json projectRenameMove(const std::wstring& oldPath, const std::wstring& newPath);
Json projectCopyFile(const std::wstring& srcPath, const std::wstring& dstPath);
Json projectDeleteFile(const std::wstring& path);
Json copyExportFile(const std::wstring& srcPath, const std::wstring& dstPath, bool allowOverwrite);
bool isDropboxPath(const std::wstring& path);
Json detectSyncFolderInfo(const std::wstring& path, const std::vector<std::wstring>& customDirs = {});
bool isConflictCopyForStem(const std::wstring& candidateName, const std::wstring& stem, const std::wstring& ext);
Json listConflictCopies(const std::wstring& texPath);
Json archiveConflictCopy(const std::wstring& conflictPath, const std::wstring& workDir, const std::wstring& userDataDir,
                         const std::wstring& activeTexPath = L"", const std::string& expectedSha256 = "");
Json publishLocalPdfToSyncDir(const std::wstring& localPdfPath, const std::wstring& rootTexPath, const std::wstring& userDataDir,
                              bool includeSynctex, bool isolateCache);
Json getLastPublishedSnapshot(const std::wstring& rootTexPath, const std::wstring& userDataDir, bool isolateCache);
Json remoteTestSsh(const std::string& host, int port, const std::string& remoteRoot, const std::string& engine);
Json remoteCompileSsh(const std::wstring& activeFile, const std::wstring& userDataDir, const std::string& host, int port,
                      const std::string& remoteRoot, const std::string& engine, const std::string& syncMode);
void stopRemoteCompileSsh();
Json httpRequestJson(const std::wstring& host, int port, bool useHttps, const std::wstring& method,
                     const std::wstring& path, const std::string& body = "", const std::wstring& extraHeaders = L"");
bool writeFileUtf8Atomic(const std::wstring& path, const std::string& content, std::string& err,
                                bool prependBom = false, bool failIfExists = false, bool* outExistsConflict = nullptr,
                                const std::string& verifyExpectedSha = "", std::string* outActualSha = nullptr,
                                const std::function<bool()>& validate = {});
bool decodeBase64Strict(const std::string& input, std::string& out, size_t maxBytes, bool allowEmpty = false);
std::string sha256Hex(const std::string& data);
std::string encodeBase64(const std::string& data);
Json collabReadJsonFile(const std::wstring& docDir, const std::string& relPath);
Json collabWriteJsonFile(const std::wstring& docDir, const std::string& relPath, const std::string& content, const std::string& expectedSha256 = "");
Json collabListProjectFiles(const std::wstring& docDir);
Json collabReadFileBase64(const std::wstring& docDir, const std::string& relPath);
Json collabWriteFileBase64(const std::wstring& docDir, const std::string& relPath, const std::string& bytesBase64, const std::string& expectedSha256 = "");
Json collabRunSnapshotLatexdiff(const TexToolchain& tc, const std::wstring& workDir, const std::string& rootRelPath,
                                const Json& oldFilesArr, const Json& newFilesArr, const std::string& engine,
                                const std::wstring& userDataDir = L"", bool isolateCache = false);
Json gitSafeClone(const std::string& url, const std::wstring& targetDir);
bool isSafeGitArgList(const std::vector<std::wstring>& args, std::string& reason);

} // namespace texline
