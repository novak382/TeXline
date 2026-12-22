#pragma once
#include "json.h"
#include "tex_engine.h"
#include <functional>
#include <string>

namespace texline {

using LspEventEmitter = std::function<void(const Json&)>;

Json lspStatus(const TexToolchain& tc);
Json lspEnsureStarted(const TexToolchain& tc, const std::wstring& rootDir, LspEventEmitter emit);
Json lspNotify(const std::string& method, const Json& params);
Json lspRequest(const std::string& method, const Json& params, int timeoutMs = 2500);
void lspShutdown();

} // namespace texline
