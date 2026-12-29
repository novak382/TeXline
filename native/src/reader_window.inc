// The editor owns the HWND. There is no PDF WebView or hidden browser controller.
#include <commctrl.h>
#include <commdlg.h>
#include <iomanip>
#include <set>
#include <array>
#include <condition_variable>
namespace reader_window {
#include "reader_words.h"
static bool docked=false;
#define TXL_READER_HOST
#include "../reader/reader.cpp"
#undef TXL_READER_HOST
static thread renderer;
static wstring pendingFile;
static atomic<uint64_t> revision;
static atomic<bool> inverseRunning;
static bool openedNew=false;
#include "reader_marks.inc"
static constexpr UINT reportTimer=0x5946;
#include "reader_dock.inc"
static constexpr UINT reload=WM_APP+82;
static constexpr UINT changeTimer=0x5947;
static Json target;
static bool active(){return native_preview::enabled()&&win;}
static void loop(){
 for(;;){
  wstring path;uint64_t rev;
  {
   unique_lock l(mx);
   cv.wait(l,[]{return done||restart;});
   if(done)return;
   path=pendingFile;rev=revision.load();restart=false;
   sizesIn.clear();outlineIn.clear();completed.clear();jobs.clear();
   errorIn=requested=false;resultSeq=0;
  }
  handle=snapshotFile(path,rev);
  if(handle!=INVALID_HANDLE_VALUE){
   if(GetFileType(handle)==FILE_TYPE_DISK)worker();else fail();
   CloseHandle(handle);handle=INVALID_HANDLE_VALUE;
  }else fail();
 }
}
#include "reader_loupe.inc"
static void attach(HWND h){
 paintExtras=paintWithLens;openUri=visit;
 win=h;en=isEnUiFromSettings();testing=!g_app.verifyDir.empty();
 profile=g_app.userDataDir;exe=texline::web_reader::executable();
 unit=GetDpiForWindow(h)/96.;RECT rc{};GetClientRect(h,&rc);
 width=rc.right;height=rc.bottom;
 font=CreateFontW(-px(12),0,0,0,FW_NORMAL,0,0,0,DEFAULT_CHARSET,0,0,ANTIALIASED_QUALITY,0,L"Segoe UI");
 edit=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|ES_AUTOHSCROLL,width-px(226),px(16),px(212),px(30),h,nullptr,g_app.hInstance,nullptr);
 SendMessageW(edit,EM_SETLIMITTEXT,256,0);SendMessageW(edit,WM_SETFONT,(WPARAM)font,0);
 oldEdit=(WNDPROC)SetWindowLongPtrW(edit,GWLP_WNDPROC,(LONG_PTR)searchProc);
 done=false;restart=false;renderer=thread(loop);
 g_app.pdfWin.ready=true;
 InvalidateRect(h,nullptr,TRUE);
}
static void detach(){
 if(!win)return;
 trail.clear();resetLens();resetReaderInput();clearMark();
 ++revision;
 {lock_guard l(mx);done=true;++epoch;++searchEpoch;}
 cv.notify_all();if(renderer.joinable())renderer.join();
 controls::stopMotion();
 if(controls::labelFont)DeleteObject(controls::labelFont);
 controls::labelFont=nullptr;controls::hot=controls::None;controls::focused=controls::compact=false;
 marks::clear();docked=false;trackingThumb=false;
 DeleteObject(font);edit=win=nullptr;font=nullptr;
 pages={};offsets={};cache.clear();scheduled.clear();toc.clear();
 completed.clear();jobs.clear();outlineIn.clear();sizesIn.clear();
 target={};file.clear();pendingFile.clear();query.clear();lastQuery.clear();
 loading=failed=stale=missing=seekHit=selecting=drag=false;
 hit={};zoom=1;panX=scrollY=0;restorePage=-1;selected=anchor=endChar=-1;
}
static void open(){
 if(!win||g_app.activePdfPath.empty())return;
 auto next=utf8ToWide(g_app.activePdfPath);
 replace(next.begin(),next.end(),L'/',L'\\');
 if(next.empty()||next.find(L'\0')!=wstring::npos||next.starts_with(L"\\")||next.find(L':',2)!=wstring::npos||
    !fs::path(next).is_absolute()||_wcsicmp(fs::path(next).extension().c_str(),L".pdf"))return;
 trail.clear();resetLens();resetReaderInput();clearMark();
 ++revision;
 const bool same=next==file&&!pages.empty();
 openedNew=!same;
 if(next!=file){
  g_app.pdfWatcherTargetsEditor=false;
  g_app.pdfWatcher.watch(next,[h=win,gen=g_app.pdfWin.generation.load()](const wstring&,const WIN32_FILE_ATTRIBUTE_DATA* meta){
   if(meta&&gen==g_app.pdfWin.generation.load())PostMessageW(h,reload,0,0);
  });
 }
 KillTimer(win,changeTimer);
 if(same){
  int n=current();restorePage=n+clamp((scrollY+.5*height-offsets[n])/(offsets[n+1]-offsets[n]),0.,.999999);
 }else{
  restorePage=-1;cache.clear();pages.clear();offsets.clear();zoom=1;panX=scrollY=0;
 }
 target={};file=next;stale=same;loading=true;failed=missing=seekHit=false;
 scheduled.clear();toc.clear();selected=anchor=endChar=-1;hit={};
 marks::open();ShowWindow(edit,SW_HIDE);SetWindowTextW(win,(file.filename().wstring()+L"   ·   TeXline").c_str());
 {lock_guard l(mx);pendingFile=next;restart=true;++epoch;++searchEpoch;}
 cv.notify_all();InvalidateRect(win,nullptr,FALSE);
}
static void go(const Json& p){
 if(loading||pages.empty()){target=p;return;}
 const auto* center=p.get("pdfCenter");
 int n=clamp(iArg(center?center:&p,"page",iArg(&p,"pdfPage",1))-1,0,int(pages.size())-1);
 if(p.get("pdfPath")){
  auto path=wArg(&p,"pdfPath");replace(path.begin(),path.end(),L'/',L'\\');
  if(_wcsicmp(path.c_str(),file.c_str()))return;
 }
 double z=nArg(center?center:&p,center?"scale":"pdfScale",0.);
 const auto fit=center?sArg(center,"fit"):sArg(&p,"pdfFitMode");
 const double base=scale()/zoom;
 if(fit=="fitWidth")z=1.;
 else if(fit=="fitPage")z=min(pageWidthBudget()/pages[n].w,max(1,height-px(docked?4:18))/pages[n].h)/base;
 else if(z>0&&fit=="actual")z=z*unit/base;
 if(z>0){zoom=clamp(z,.35,5.);layout();}
 double y=center?nArg(center,"y",.5):nArg(&p,"y",0.)/pages[n].h;
 double x=center?nArg(center,"x",.5):nArg(&p,"x",pages[n].w*.5)/pages[n].w;
 scrollY=offsets[n]+clamp(y,0.,1.)*pages[n].h*scale()-height*.5;
 panX=(clamp(x,0.,1.)-.5)*pages[n].w*scale();
 if(!center&&!p.get("y"))scrollY=offsets[n]-pageTop();
 if(p.get("x")&&p.get("y")&&p.get("w")){
  marker=p;SetTimer(win,markTimer,1700,nullptr);
 }
 request();SetTimer(win,reportTimer,100,nullptr);
}
static void control(const string& action){
 if(!readable())return;
 if(action=="lensOn"||action=="lensOff"){resetLens();lensPinned=action=="lensOn";}
 else if(action=="outline")onOutline();
 else if(action=="in"||action=="out")setZoom(zoom*(action=="in"?1.15:1./1.15),width/2,height/2);
 else if(action=="fit")setZoom(zoom==1.?unit/scale():1.,width/2,height/2);
 SetTimer(win,reportTimer,90,nullptr);
}
static void report(const char* action=nullptr){
 if(loading||pages.empty()||failed)return;
 int n=current();
 Json r=Json::object(),c=Json::object();
 c["page"]=n+1;c["fit"]=zoom==1.?"fitWidth":"actual";c["scale"]=scale()/unit;
 c["x"]=clamp(.5+panX/(pages[n].w*scale()),0.,1.);
 c["y"]=clamp((scrollY+height*.5-offsets[n])/(pages[n].h*scale()),0.,1.);
 r["pdfCenter"]=c;r["pdfPage"]=n+1;r["pdfFitMode"]=zoom==1.?"fitWidth":"actual";
 r["pdfPath"]=wideToUtf8(file.wstring());r["pdfScrollTop"]=scrollY;
 r["pdfTotalPages"]=int(pages.size());r["pdfZoom"]=int(round(zoom*100));r["pdfScale"]=scale()/unit;r["embedded"]=docked;r["armed"]=pointCite!=nullptr;
 r["loupe"]=lensPinned;
 if(action)r["readingEvent"]=action;
 emitEvent(g_app.editorWin,"pdf.stateChanged",r);
}
static void inverse(POINT p){
 if(pages.empty()||loading||failed||stale)return;
 int n=pageAt(scrollY+p.y);auto b=box(n);
 if(!PtInRect(&b,p)||!cache.count(n)||inverseRunning.exchange(true))return;
 double x=double(p.x-b.left)*pages[n].w/(b.right-b.left),y=double(p.y-b.top)*pages[n].h/(b.bottom-b.top);
 auto path=file;auto rev=revision.load();auto gen=g_app.editorWin.generation.load();
 ++g_app.activeRpcWorkers;
 thread([=]{
  try{
   auto r=runSynctexInverse(snapshotTexTools(),path.wstring(),n+1,x,y,path.parent_path().wstring(),g_app.userDataDir);
   if(bArg(&r,"ok")&&rev==revision.load()&&iArg(&r,"line")>0){
    Json ev=Json::object();ev["event"]="editor.inverseSync";ev["data"]=r;enqueueJs(g_app.editorWin,ev.dump(),gen);
   }
  }catch(...){}
  inverseRunning=false;
  if(g_app.activeRpcWorkers.fetch_sub(1)==1){lock_guard l(g_app.rpcDrainMu);g_app.rpcDrainCv.notify_all();}
 }).detach();
}
static LRESULT dispatch(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==lensReady){
  if(w==lensToken.load()){
   {lock_guard g(mx);lensView=move(lensResult);}
   lensPaintPoint=lensPoint;lensPaintPage=lensPage;
   InvalidateRect(h,nullptr,FALSE);
  }
  return 0;
 }
 if(docked&&trackScroll(h,m,w,l))return 0;
 if(m!=WM_MOUSEMOVE||controls::at({GET_X_LPARAM(l),GET_Y_LPARAM(l)})==controls::None)lensEvent(h,m,w,l);
 else resetLens(false);
 if(docked&&m==WM_MOUSEMOVE&&!selecting&&!drag){
  POINT p{GET_X_LPARAM(l),GET_Y_LPARAM(l)};
  if(controls::hot!=controls::None||controls::at(p)!=controls::None){controls::hover(p);return 0;}
  return DefWindowProcW(h,m,w,l);
 }
 if(m==WM_TIMER&&w==markTimer){clearMark();return 0;}
 if(m==WM_SETCURSOR&&pointCite){SetCursor(LoadCursorW(nullptr,IDC_CROSS));return TRUE;}
 if(m==WM_LBUTTONDOWN&&!loading)SetFocus(h);
 if(m==WM_KEYDOWN&&w==VK_ESCAPE)clearMark();
 if(m==reload){SetTimer(h,changeTimer,135,nullptr);return 0;}
 if(m==WM_TIMER&&w==changeTimer){KillTimer(h,changeTimer);open();return 0;}
 if(!pages.empty()&&m==WM_SYSKEYDOWN&&(w==VK_LEFT||w==VK_RIGHT)){
  report(w==VK_LEFT?"back":"forward");return 0;
 }
 if(m==WM_TIMER&&w==reportTimer){KillTimer(h,w);report();return 0;}
 if(m==WM_LBUTTONDOWN&&GetKeyState(VK_CONTROL)<0){inverse({GET_X_LPARAM(l),GET_Y_LPARAM(l)});return 0;}
 if(m==WM_KEYDOWN&&(w==VK_F11||(!docked&&w==VK_ESCAPE&&g_app.pdfWin.isFullscreen&&!IsWindowVisible(edit)))){
  auto& slot=docked?g_app.editorWin:g_app.pdfWin;
  if(!slot.isFullscreen&&IsWindowVisible(edit))controls::dismiss();
  controls::hot=controls::None;
  toggleFullscreen(slot,!slot.isFullscreen);
  if(!docked){controls::focused=slot.isFullscreen;InvalidateRect(h,nullptr,FALSE);}
  return 0;
 }
 if(m==update){
  lock_guard g(mx);
  if(restart)return 0;
  if(loading){
   if(sizesIn.empty()&&!errorIn)return 0;
   loading=false;scheduled.clear();
  }
 }
 if(stale&&m==WM_LBUTTONDOWN)return 0;
 if(loading&&(m==WM_MOUSEWHEEL||m==WM_LBUTTONDOWN||m==WM_KEYDOWN))return 0;
 if(marks::event(h,m,w,l))return 0;
 const auto rc=events(h,m,w,l);
 if(m==update&&target.type==Json::Object&&!loading&&!pages.empty()){
  auto pending=move(target);target={};go(pending);
 }
 if(m==WM_SIZE||m==WM_MOUSEWHEEL||m==WM_LBUTTONUP||m==WM_KEYDOWN||m==update)SetTimer(h,reportTimer,140,nullptr);
 return rc;
}
}
