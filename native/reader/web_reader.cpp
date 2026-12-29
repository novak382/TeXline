// Reading mode inside TeXline.exe. No editor RPC, compiler or MCP listener.
#ifndef UNICODE
#define UNICODE
#endif
#define _UNICODE
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <initguid.h>
#include <knownfolders.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <commdlg.h>
#include <shellapi.h>
#include <dwmapi.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstring>
#include <functional>
#include <filesystem>
#include <fstream>
#include <cmath>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "WebView2.h"
#include "json.h"
#include "reader_words.h"
#include "web_reader.h"

using namespace std;
using namespace texline;
namespace fs=std::filesystem;
namespace {
template<class I,class... A> struct Callback final : I {
    atomic<ULONG> count{1};
    IID id;
    function<HRESULT(A...)> run;
    Callback(REFIID i,function<HRESULT(A...)> f):id(i),run(move(f)){}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID i,void** ptr) override {
        if(!ptr)return E_POINTER;
        *ptr=nullptr;
        if(i!=id && i!=IID_IUnknown)return E_NOINTERFACE;
        *ptr=static_cast<I*>(this);AddRef();return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override {return ++count;}
    ULONG STDMETHODCALLTYPE Release() override {ULONG n=--count;if(!n)delete this;return n;}
    HRESULT STDMETHODCALLTYPE Invoke(A... args) override {return run(args...);}
};
HWND win;
fs::path exe,file,profile,verify,legacy;
ICoreWebView2Environment* env;
ICoreWebView2Controller* controller;
ICoreWebView2* web;
constexpr wchar_t uri[]=L"https://reader.texline.local/reader.html";
constexpr UINT chooseMessage=WM_APP+1;
bool full=false,ready=false,closing=false,lowMemory=false;
WINDOWPLACEMENT previous{sizeof(previous)};
LONG_PTR originalStyle;
wstring take(wchar_t* raw){
    wstring value=raw?raw:L"";CoTaskMemFree(raw);return value;
}
void post(const Json& msg){
    if(web)web->PostWebMessageAsJson(utf8ToWide(msg.dump()).c_str());
}
void send(const char* kind){
    Json j=Json::object();j["reader"]=kind;j["full"]=full;j["max"]=bool(IsZoomed(win));post(j);
}
void fail(){
    if(win)PostMessageW(win,WM_APP+2,0,0);
}
bool pdfPath(const fs::path& p){
    if(!p.is_absolute()||_wcsicmp(p.extension().c_str(),L".pdf")||p.native().find(L'"')!=wstring::npos)return false;
    error_code ec;return fs::is_regular_file(p,ec)&&!ec;
}
wstring choose(){
    vector<wchar_t> buf(32768);
    OPENFILENAMEW of{sizeof(of)};of.hwndOwner=win;of.lpstrFile=buf.data();of.nMaxFile=DWORD(buf.size());
    of.lpstrTitle=word("choose");of.lpstrFilter=L"PDF\0*.pdf\0\0";
    of.Flags=OFN_FILEMUSTEXIST|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR|OFN_DONTADDTORECENT;
    return GetOpenFileNameW(&of)?wstring(buf.data()):L"";
}
void launch(const fs::path& p){
    if(!pdfPath(p))return;
    wstring cmd=L"\""+exe.wstring()+L"\" "+(en?L"--en ":L"--zh ")+L"\""+p.wstring()+L"\"";
    if(legacy.empty())cmd+=L" --user-data-dir \""+profile.native()+L"\"";
    STARTUPINFOW si{sizeof(si)};PROCESS_INFORMATION pi{};
    if(CreateProcessW(exe.c_str(),cmd.data(),nullptr,nullptr,FALSE,0,nullptr,exe.parent_path().c_str(),&si,&pi)){
        CloseHandle(pi.hThread);CloseHandle(pi.hProcess);
    }
}
// Only file objects granted by WebView2 are accepted here. Never treat a
// path, file: URL, or other string in a page message as a launch request.
void openDroppedFiles(ICoreWebView2WebMessageReceivedEventArgs* event){
    if(!verify.empty() || closing)return;
    ICoreWebView2WebMessageReceivedEventArgs2* args=nullptr;
    if(FAILED(event->QueryInterface(IID_ICoreWebView2WebMessageReceivedEventArgs2,(void**)&args)))return;
    ICoreWebView2ObjectCollectionView* objects=nullptr;
    auto hr=args->get_AdditionalObjects(&objects);
    args->Release();
    if(FAILED(hr)||!objects)return;
    UINT32 n=0;
    if(SUCCEEDED(objects->get_Count(&n))){
        for(UINT32 i=0;i<min<UINT32>(n,12);++i){
            IUnknown* object=nullptr;
            if(FAILED(objects->GetValueAtIndex(i,&object))||!object)continue;
            ICoreWebView2File* dropped=nullptr;
            hr=object->QueryInterface(IID_ICoreWebView2File,(void**)&dropped);
            object->Release();
            if(FAILED(hr)||!dropped)continue;
            wchar_t* path=nullptr;
            hr=dropped->get_Path(&path);
            dropped->Release();
            auto local=take(path);
            if(SUCCEEDED(hr)&&!local.empty())launch(local);
        }
    }
    objects->Release();
}
string digest(const void* data, ULONG bytes){
    BCRYPT_ALG_HANDLE alg=nullptr;BYTE hash[32]{};
    if(BCryptOpenAlgorithmProvider(&alg,BCRYPT_SHA256_ALGORITHM,nullptr,0)<0)return {};
    auto ok=BCryptHash(alg,nullptr,0,(PUCHAR)data,bytes,hash,32);
    BCryptCloseAlgorithmProvider(alg,0);
    if(ok<0)return {};
    string s;
    for(BYTE c:hash){const char* x="0123456789abcdef";s+=x[c>>4];s+=x[c&15];}
    return s;
}
#include "reader_export.inc"

string idForFile(Json& msg){
    // Read the old Reader's page fraction once, without changing its settings.
    HANDLE h=CreateFileW(file.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
                         nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    if(h==INVALID_HANDLE_VALUE)return {};
    BY_HANDLE_FILE_INFORMATION d{};
    bool valid=GetFileInformationByHandle(h,&d);
    output.initial.capture(h);
    msg["size"]=double(output.initial.size());
    CloseHandle(h);
    if(!valid)return {};
    DWORD id[]={d.dwVolumeSerialNumber,d.nFileIndexHigh,d.nFileIndexLow,
                d.ftLastWriteTime.dwHighDateTime,d.ftLastWriteTime.dwLowDateTime};
    auto hash=digest(id,sizeof(id));
    if(hash.empty())return {};
    if(!legacy.empty()){
        double pos,zoom;
        auto path=legacy/hash;
        error_code ec;
        if(fs::file_size(path,ec)<128&&!ec&&ifstream(path)>>pos>>zoom&&
           isfinite(pos)&&pos>=0&&pos<100000&&zoom>=.35&&zoom<=5){
            msg["legacyTop"]=pos;msg["legacyScale"]=zoom;
        }
    }
    auto key=file.wstring()+L"|"+utf8ToWide(hash)+L"|"+to_wstring(d.nFileSizeHigh)+L"|"+to_wstring(d.nFileSizeLow);
    return digest(key.data(),ULONG(key.size()*sizeof(wchar_t)));
}
void resize(){
    if(!controller||!win)return;
    RECT r{};GetClientRect(win,&r);controller->put_Bounds(r);
}
void visibility(bool hidden){
    if(!controller)return;
    if(hidden!=lowMemory && web){
        ICoreWebView2_19* v=nullptr;
        if(SUCCEEDED(web->QueryInterface(IID_ICoreWebView2_19,(void**)&v))&&v){
            auto level=hidden?COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW:COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL;
            if(SUCCEEDED(v->put_MemoryUsageTargetLevel(level)))lowMemory=hidden;
            v->Release();
        }
    }
    controller->put_IsVisible(!hidden);
    if(!hidden)resize();
}
void toggleFull(){
    if(!full){
        MONITORINFO mi{sizeof(mi)};
        if(!GetMonitorInfoW(MonitorFromWindow(win,MONITOR_DEFAULTTONEAREST),&mi)||!GetWindowPlacement(win,&previous))return;
        originalStyle=GetWindowLongPtrW(win,GWL_STYLE);full=true;
        SetWindowLongPtrW(win,GWL_STYLE,originalStyle&~WS_OVERLAPPEDWINDOW);
        auto r=mi.rcMonitor;
        SetWindowPos(win,HWND_TOP,r.left,r.top,r.right-r.left,r.bottom-r.top,SWP_FRAMECHANGED);
    }else{
        full=false;SetWindowLongPtrW(win,GWL_STYLE,originalStyle);
        SetWindowPlacement(win,&previous);
        SetWindowPos(win,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER);
    }
    resize();send("state");
}
void snapshot(const wstring& name){
    // An explicit verification launch can emit numbered PNGs only, without overwrites.
    if(verify.empty()||name.size()!=2||name.find_first_not_of(L"0123456789")!=wstring::npos)return;
    IStream* stream=nullptr;
    if(FAILED(SHCreateStreamOnFileEx((verify/(name+L".png")).c_str(),STGM_WRITE|STGM_SHARE_EXCLUSIVE|STGM_FAILIFTHERE,
                                   FILE_ATTRIBUTE_NORMAL,TRUE,nullptr,&stream)))return;
    using Handler=Callback<ICoreWebView2CapturePreviewCompletedHandler,HRESULT>;
    auto* fn=new Handler(IID_ICoreWebView2CapturePreviewCompletedHandler,[](HRESULT hr)->HRESULT{
        send(SUCCEEDED(hr)?"captured":"capture-error");return S_OK;});
    web->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,stream,fn);
    fn->Release();stream->Release();
}
#include "reader_codex.inc"

HRESULT receive(ICoreWebView2*,ICoreWebView2WebMessageReceivedEventArgs* e){
    if(!win||!web)return S_OK;
    wchar_t *s=nullptr;e->get_Source(&s);if(take(s)!=uri)return S_OK;
    s=nullptr;if(FAILED(e->TryGetWebMessageAsString(&s)))return S_OK;
    const auto cmd=take(s);
    if(cmd==L"ready"&&!ready){
        ready=true;Json j=Json::object();j["reader"]="start";j["name"]=wideToUtf8(file.filename().wstring());
        auto id=idForFile(j);j["id"]=id;j["en"]=en;j["full"]=full;j["max"]=bool(IsZoomed(win));post(j);
    }else if(cmd.starts_with(L"out:")&&ready&&!closing)output.receive(cmd.substr(4));
    else if(cmd.starts_with(L"ask:")&&ready&&!closing)codexReceive(cmd.substr(4));
    else if(cmd==L"drop")openDroppedFiles(e);
    else if(cmd==L"duplicate"&&verify.empty()&&!closing)launch(file);
    else if(cmd==L"close")PostMessageW(win,WM_CLOSE,0,0);
    else if(cmd==L"closed"&&closing)PostMessageW(win,WM_APP+3,0,0);
    else if(cmd==L"open")PostMessageW(win,chooseMessage,0,0);
    else if(cmd==L"min")ShowWindow(win,SW_MINIMIZE);
    else if(cmd==L"max"&&!full)ShowWindow(win,IsZoomed(win)?SW_RESTORE:SW_MAXIMIZE);
    else if(cmd==L"full")toggleFull();
    else if(cmd==L"drag"&&!full){
        POINT pt{};GetCursorPos(&pt);ReleaseCapture();PostMessageW(win,WM_NCLBUTTONDOWN,HTCAPTION,MAKELPARAM(pt.x,pt.y));
    }else if(cmd.size()==5&&cmd.starts_with(L"edge")&&cmd[4]>=L'0'&&cmd[4]<=L'7'&&!full&&!IsZoomed(win)){
        POINT pt{};GetCursorPos(&pt);ReleaseCapture();PostMessageW(win,WM_NCLBUTTONDOWN,HTLEFT+(cmd[4]-L'0'),MAKELPARAM(pt.x,pt.y));
    }else if(cmd.starts_with(L"snap:"))snapshot(cmd.substr(5));
    else if(cmd.starts_with(L"link:")&&cmd.size()<4096&&verify.empty()){
        wstring link=cmd.substr(5);
        if((link.starts_with(L"https://")||link.starts_with(L"http://"))&&
           none_of(link.begin(),link.end(),[](wchar_t c){return c<=32||c=='"'||c=='\\';}))
            ShellExecuteW(win,L"open",link.c_str(),nullptr,nullptr,SW_SHOWNORMAL);
    }
    return S_OK;
}
HRESULT serve(ICoreWebView2*,ICoreWebView2WebResourceRequestedEventArgs* e){
    ICoreWebView2WebResourceRequest* req=nullptr;
    if(FAILED(e->get_Request(&req))||!req)return E_FAIL;
    wchar_t *url=nullptr,*method=nullptr;
    req->get_Uri(&url);req->get_Method(&method);req->Release();
    auto u=take(url),m=take(method);
    IStream* stream=nullptr;
    // Only the command-line document is available. Never resolve a client-supplied path.
    if(u.starts_with(L"https://texline.pdf/file?path=current&t=")&&m==L"GET")
        SHCreateStreamOnFileEx(file.c_str(),STGM_READ|STGM_SHARE_DENY_NONE,FILE_ATTRIBUTE_NORMAL,FALSE,nullptr,&stream);
    ICoreWebView2WebResourceResponse* reply=nullptr;
    env->CreateWebResourceResponse(stream,stream?200:404,stream?L"OK":L"Not Found",
      L"Content-Type: application/pdf\r\nAccess-Control-Allow-Origin: https://reader.texline.local\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff",&reply);
    if(stream)stream->Release();
    if(!reply)return E_FAIL;
    auto result=e->put_Response(reply);reply->Release();return result;
}
HRESULT attached(HRESULT hr,ICoreWebView2Controller* c){
    if(!win)return S_OK;
    if(FAILED(hr)||!c||FAILED(c->get_CoreWebView2(&web))||!web){fail();return S_OK;}
    controller=c;controller->AddRef();
    ICoreWebView2Controller4* drop=nullptr;
    if(SUCCEEDED(c->QueryInterface(IID_ICoreWebView2Controller4,(void**)&drop))){
        drop->put_AllowExternalDrop(TRUE);
        drop->Release();
    }
    ICoreWebView2Settings* st=nullptr;
    if(SUCCEEDED(web->get_Settings(&st))){
        st->put_IsStatusBarEnabled(FALSE);st->put_IsZoomControlEnabled(FALSE);st->put_AreDevToolsEnabled(FALSE);
        st->put_AreHostObjectsAllowed(FALSE);st->put_AreDefaultContextMenusEnabled(FALSE);st->Release();
    }
    ICoreWebView2_3* v=nullptr;
    if(FAILED(web->QueryInterface(IID_ICoreWebView2_3,(void**)&v))){fail();return S_OK;}
    hr=v->SetVirtualHostNameToFolderMapping(L"reader.texline.local",(exe.parent_path()/L"dist").c_str(),COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY);
    v->Release();
    if(FAILED(hr)||FAILED(web->AddWebResourceRequestedFilter(L"https://texline.pdf/*",COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL))){fail();return S_OK;}
    EventRegistrationToken tok{};
    auto* rh=new Callback<ICoreWebView2WebResourceRequestedEventHandler,ICoreWebView2*,ICoreWebView2WebResourceRequestedEventArgs*>(IID_ICoreWebView2WebResourceRequestedEventHandler,serve);
    hr=web->add_WebResourceRequested(rh,&tok);rh->Release();if(FAILED(hr)){fail();return S_OK;}
    auto* nav=new Callback<ICoreWebView2NavigationStartingEventHandler,ICoreWebView2*,ICoreWebView2NavigationStartingEventArgs*>(IID_ICoreWebView2NavigationStartingEventHandler,[](ICoreWebView2*,auto* e)->HRESULT{
        wchar_t* s=nullptr;e->get_Uri(&s);if(take(s)!=uri)e->put_Cancel(TRUE);return S_OK;});
    hr=web->add_NavigationStarting(nav,&tok);nav->Release();if(FAILED(hr)){fail();return S_OK;}
    auto* nw=new Callback<ICoreWebView2NewWindowRequestedEventHandler,ICoreWebView2*,ICoreWebView2NewWindowRequestedEventArgs*>(IID_ICoreWebView2NewWindowRequestedEventHandler,[](ICoreWebView2*,auto* e)->HRESULT{return e->put_Handled(TRUE);});
    hr=web->add_NewWindowRequested(nw,&tok);nw->Release();if(FAILED(hr)){fail();return S_OK;}
    auto* msg=new Callback<ICoreWebView2WebMessageReceivedEventHandler,ICoreWebView2*,ICoreWebView2WebMessageReceivedEventArgs*>(IID_ICoreWebView2WebMessageReceivedEventHandler,receive);
    hr=web->add_WebMessageReceived(msg,&tok);msg->Release();if(FAILED(hr)){fail();return S_OK;}
    visibility(IsIconic(win));
    if(FAILED(web->Navigate(uri)))fail();
    return S_OK;
}
HRESULT created(HRESULT hr,ICoreWebView2Environment* e){
    if(!win)return S_OK;
    if(FAILED(hr)||!e){fail();return S_OK;}
    env=e;env->AddRef();
    auto* cb=new Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,HRESULT,ICoreWebView2Controller*>(IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,attached);
    hr=e->CreateCoreWebView2Controller(win,cb);cb->Release();if(FAILED(hr))fail();return S_OK;
}
LRESULT CALLBACK proc(HWND h,UINT msg,WPARAM w,LPARAM l){
    switch(msg){
    case WM_NCCALCSIZE:
        if(w){
            if(!full&&IsZoomed(h)){
                MONITORINFO mi{sizeof(mi)};GetMonitorInfoW(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST),&mi);
                reinterpret_cast<NCCALCSIZE_PARAMS*>(l)->rgrc[0]=mi.rcWork;
            }
            return 0;
        }
        break;
    case WM_GETMINMAXINFO:{
        auto q=reinterpret_cast<MINMAXINFO*>(l);int dpi=GetDpiForWindow(h);
        q->ptMinTrackSize={MulDiv(300,dpi,96),MulDiv(260,dpi,96)};return 0;}
    case WM_SIZE:
        visibility(w==SIZE_MINIMIZED);
        if(ready)send("state");
        return 0;
    case WM_MOVE:if(controller)controller->NotifyParentWindowPositionChanged();break;
    case WM_DPICHANGED:{
        auto b=(RECT*)l;SetWindowPos(h,nullptr,b->left,b->top,b->right-b->left,b->bottom-b->top,SWP_NOACTIVATE|SWP_NOZORDER);
        resize();return 0;}
    case WM_SETFOCUS:if(controller)controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);return 0;
    case WM_DROPFILES:{
        auto d=(HDROP)w;wchar_t name[32768];
        for(UINT i=0;i<12&&DragQueryFileW(d,i,name,32768);++i)launch(name);
        DragFinish(d);return 0;}
    case chooseMessage:{auto p=choose();if(!p.empty())launch(p);return 0;}
    case OutputCopy::dialogMessage: output.chooseTarget(w);return 0;
    case OutputCopy::copyMessage: output.copied(w,l!=0);return 0;
    case WM_APP+17:codexFlush();return 0;
    case WM_APP+2:
        if(verify.empty())MessageBoxW(h,word("failure"),L"TeXline Reader",MB_ICONERROR);
        DestroyWindow(h);return 0;
    case WM_CLOSE:
        output.reset();
        if(ready&&!closing&&SetTimer(h,1,500,nullptr)){closing=true;send("closing");return 0;}
        DestroyWindow(h);return 0;
    case WM_TIMER:
        if(w==OutputCopy::timer){output.checkDeadline();return 0;}
        if(w!=1)break;
        [[fallthrough]];
    case WM_APP+3:DestroyWindow(h);return 0;
    case WM_DESTROY:
        codexClose();
        output.reset();
        win=nullptr;
        if(controller){controller->Close();controller->Release();controller=nullptr;}
        if(web){web->Release();web=nullptr;}
        PostQuitMessage(0);return 0;
    }
    return DefWindowProcW(h,msg,w,l);
}
}
namespace texline::web_reader {
fs::path executable(){
    wchar_t buf[32768]{};
    const auto size=GetModuleFileNameW(nullptr,buf,32768);
    return size && size<32768 ? fs::path(buf) : fs::path();
}
bool requested(int argc,wchar_t* const* argv){
    for(int i=1;i<argc;++i){
        const wstring_view arg(argv[i]);
        if(arg==L"--reader")return true;
        if(arg==L"--user-data-dir"||arg==L"--verify-dir"||arg==L"--dist-dir"){++i;continue;}
        if(arg==L"--open"&&i+1<argc) return !_wcsicmp(fs::path(argv[i+1]).extension().c_str(),L".pdf");
        if(!arg.empty()&&arg.front()!=L'-')return !_wcsicmp(fs::path(arg).extension().c_str(),L".pdf");
    }
    return false;
}
int run(HINSTANCE app,int show,int n,wchar_t* const* argv){
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if(FAILED(CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED)))return 1;
    exe=executable();if(exe.empty())return 1;
    wchar_t* area=nullptr;
    if(FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&area)))return 1;
    profile=fs::path(take(area))/L"TeXline"/L"Reader.WebView2";
    en=PRIMARYLANGID(GetUserDefaultUILanguage())!=LANG_CHINESE;
    vector<fs::path> files;bool isolated=false;
    for(int i=1;i<n;i++){
        wstring a=argv[i];
        if(a==L"--user-data-dir"&&i+1<n){profile=argv[++i];isolated=true;}
        else if(a==L"--verify-dir"&&i+1<n)verify=argv[++i];
        else if(a==L"--dist-dir"&&i+1<n)++i;
        else if(a==L"--open"&&i+1<n)files.emplace_back(argv[++i]);
        else if(a==L"--en")en=true;
        else if(a==L"--zh")en=false;
        else if(!a.empty()&&a[0]!=L'-'&&files.size()<12)files.emplace_back(a);
    }
    if(!isolated)legacy=profile.parent_path()/L"Reader";
    if(!isolated||!verify.is_absolute())verify.clear();
    if(files.empty()){
        auto p=choose();if(p.empty())return 0;
        files.emplace_back(p);
    }
    error_code ec;file=fs::absolute(files.front(),ec);
    if(ec||!pdfPath(file)){
        if(verify.empty())MessageBoxW(nullptr,word("failure"),L"TeXline Reader",MB_ICONERROR);
        return 2;
    }
    for(size_t i=1;i<files.size();i++)launch(fs::absolute(files[i],ec));
    WNDCLASSW wc{};wc.lpfnWndProc=proc;wc.hInstance=app;wc.lpszClassName=L"TeXlineReader";
    wc.hIcon=LoadIconW(app,MAKEINTRESOURCEW(103));wc.hCursor=LoadCursorW(nullptr,IDC_ARROW);wc.hbrBackground=(HBRUSH)(COLOR_WINDOW+1);
    RegisterClassW(&wc);
    RECT desk{};SystemParametersInfoW(SPI_GETWORKAREA,0,&desk,0);
    int width=min(desk.right-desk.left-24L,MulDiv(1250,GetDpiForSystem(),96)*1L);
    int height=min(desk.bottom-desk.top-28L,MulDiv(930,GetDpiForSystem(),96)*1L);
    win=CreateWindowW(wc.lpszClassName,(file.filename().wstring()+L"   ·   TeXline").c_str(),WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,
        (desk.left+desk.right-width)/2,(desk.top+desk.bottom-height)/2,width,height,nullptr,nullptr,app,nullptr);
    if(!win)return 3;
    DragAcceptFiles(win,TRUE);ShowWindow(win,show);UpdateWindow(win);
    auto loader=LoadLibraryExW((exe.parent_path()/L"WebView2Loader.dll").c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32);
    using CreateFn=HRESULT(STDAPICALLTYPE*)(PCWSTR,PCWSTR,ICoreWebView2EnvironmentOptions*,ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
    auto create=loader?(CreateFn)GetProcAddress(loader,"CreateCoreWebView2EnvironmentWithOptions"):nullptr;
    auto cb=new Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,HRESULT,ICoreWebView2Environment*>(IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,created);
    constexpr auto args=L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    const bool scoped=!GetEnvironmentVariableW(args,nullptr,0)&&GetLastError()==ERROR_ENVVAR_NOT_FOUND&&
        SetEnvironmentVariableW(args,L"--enable-low-end-device-mode --js-flags=--no-optimize-for-size");
    if(!create||FAILED(create(nullptr,profile.c_str(),nullptr,cb)))fail();
    if(scoped)SetEnvironmentVariableW(args,nullptr);
    cb->Release();
    MSG msg{};while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
    if(env)env->Release();
    CoUninitialize();
    return 0;
}
} // namespace texline::web_reader
