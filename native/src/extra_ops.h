#pragma once
#include "json.h"
#include "tex_engine.h"
#include <string>
#include <vector>

namespace texline {

Json runProcessArgs(const std::wstring& exePath, const std::vector<std::wstring>& args,
                    const std::wstring& workDir, const std::string& stdinData = "", DWORD timeoutMs = 20000);
Json diagnoseEnvironment(const TexToolchain& tc);
Json formatLatexDocument(const TexToolchain& tc, const std::wstring& workDir, const std::string& content, int indentWidth);
Json compileTempTexToPdf(const TexToolchain& tc, const std::wstring& workDir, const std::string& texSource,
                         const std::string& engine, const std::string& jobTag, const std::string& baseName = "preview");
Json copyAssetToFigures(const std::wstring& docDir, const std::wstring& srcFile);
Json saveClipboardImageToFigures(const std::wstring& docDir, const std::string& base64Data, const std::string& ext);
Json listFigureFiles(const std::wstring& docDir);
Json cleanTexCache(const std::wstring& docDir);
Json runLatexDiffBuild(const TexToolchain& tc, const std::wstring& workDir, const std::wstring& newPath,
                       const std::wstring& oldPath, const std::string& gitRef, const std::string& engine);
Json showPickImagesDialog(HWND owner);
Json showPickFolderDialog(HWND owner, const std::wstring& title);
Json projectCreateFile(const std::wstring& path, const std::string& content);
Json projectRenameMove(const std::wstring& oldPath, const std::wstring& newPath);
Json projectCopyFile(const std::wstring& srcPath, const std::wstring& dstPath);
Json projectDeleteFile(const std::wstring& path);
Json copyExportFile(const std::wstring& srcPath, const std::wstring& dstPath, bool allowOverwrite);
bool isDropboxPath(const std::wstring& path);
Json httpRequestJson(const std::wstring& host, int port, bool useHttps, const std::wstring& method,
                     const std::wstring& path, const std::string& body = "", const std::wstring& extraHeaders = L"");
std::string sha256Hex(const std::string& data);
std::string encodeBase64(const std::string& data);
Json collabReadJsonFile(const std::wstring& docDir, const std::string& relPath);
Json collabWriteJsonFile(const std::wstring& docDir, const std::string& relPath, const std::string& content, const std::string& expectedSha256 = "");
Json collabListProjectFiles(const std::wstring& docDir);
Json collabReadFileBase64(const std::wstring& docDir, const std::string& relPath);
Json collabWriteFileBase64(const std::wstring& docDir, const std::string& relPath, const std::string& bytesBase64, const std::string& expectedSha256 = "");
Json collabRunSnapshotLatexdiff(const TexToolchain& tc, const std::wstring& workDir, const std::string& rootRelPath,
                                const Json& oldFilesArr, const Json& newFilesArr, const std::string& engine);
Json gitSafeClone(const std::string& url, const std::wstring& targetDir);
bool isSafeGitArgList(const std::vector<std::wstring>& args, std::string& reason);

} // namespace texline
