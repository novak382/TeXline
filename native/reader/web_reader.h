#pragma once
#include <windows.h>
#include <filesystem>

namespace texline::web_reader {
bool requested(int argc, wchar_t* const* argv);
int run(HINSTANCE app, int show, int argc, wchar_t* const* argv);
std::filesystem::path executable();
}
