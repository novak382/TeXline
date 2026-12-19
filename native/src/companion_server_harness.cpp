// Host tests only. Link companion_server.cpp, tex_engine.cpp and extra_ops.cpp
// with the desktop Win32 libraries (console subsystem, no WebView2 required).
// From native/ with the same target defines as build_native.py:
// x86_64-w64-mingw32.static-g++ -std=c++20 -Wall -Wextra -Isrc src/companion_server_harness.cpp
//   src/companion_server.cpp src/tex_engine.cpp src/extra_ops.cpp -lws2_32 -liphlpapi -lbcrypt
//   -lcrypt32 -ladvapi32 -lole32 -lshlwapi -lshell32 -lwinhttp -luuid -luser32 -o companion_server_harness.exe
#include <winsock2.h>
#include <windows.h>
#include <shellapi.h>
#include "companion_server.h"
#include "json.h"
#include <filesystem>
#include <iostream>

namespace fs = std::filesystem;
using namespace texline;

static int run(int argc, wchar_t** argv) {
    NativeCompanionServer::Options options;
    options.host = "127.0.0.1";
    options.port = 0;
    fs::path root, file;
    for (int i=1; i<argc; i+=2) {
        if (i+1>=argc) return 2;
        std::wstring arg = argv[i], value = argv[i+1];
        if (arg==L"--root") root = fs::canonical(value);
        else if (arg==L"--file") file = value;
        else if (arg==L"--dist") options.distDir = wideToUtf8(fs::canonical(value).wstring());
        else if (arg==L"--host") options.host = wideToUtf8(value);
        else if (arg==L"--token") options.token = wideToUtf8(value);
        else if (arg==L"--port") {
            int port = std::stoi(value);
            if (port<0 || port>65535) return 2;
            options.port = uint16_t(port);
        } else return 2;
    }
    if (root.empty() || root==root.root_path() || options.host!="127.0.0.1") return 2;
    if (file.empty()) {
        for (auto& item : fs::directory_iterator(root)) {
            auto ext = item.path().extension().wstring();
            if (item.is_regular_file() && (!_wcsicmp(ext.c_str(),L".tex") || !_wcsicmp(ext.c_str(),L".pdf"))) {
                file = item.path();
                if (!_wcsicmp(ext.c_str(),L".tex")) break;
            }
        }
    }
    if (file.empty() && fs::is_empty(root)) {
        file = root/L"main.tex";
        HANDLE h = CreateFileW(file.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
        if (h==INVALID_HANDLE_VALUE) return 2;
        CloseHandle(h);
    }
    if (file.empty()) return 2;
    file = (root/file).lexically_normal();
    if (!fs::equivalent(file.parent_path(),root)) return 2;
    options.file = wideToUtf8(file.wstring());
    NativeCompanionServer server;
    auto error = server.start(options,[](Json message){
        if (message["event"].str!="ready") return;
        Json output = Json::object();
        auto& uri = message["uri"].str;
        output["ready"] = true;
        output["port"] = message["port"];
        output["token"] = uri.substr(uri.find("&token=")+7,32);
        std::cout << output.dump() << std::endl;
    });
    if (!error.empty()) { std::cerr << error << std::endl; return 1; }
    std::string line;
    while (std::getline(std::cin,line) && line!="stop") {}
    server.stop();
    return 0;
}
static int entry() {
    int count = 0;
    auto args = CommandLineToArgvW(GetCommandLineW(),&count);
    if (!args) return 2;
    int result = 2;
    try { result = run(count,args); } catch (...) {}
    LocalFree(args);
    return result;
}
int main() { return entry(); }
extern "C" int wmain(int, wchar_t**) { return entry(); }
