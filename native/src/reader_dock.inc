// A sibling of the editor controller. WebView contributes geometry only.
static constexpr UINT markTimer=0x5949;
static Json marker;
static void clearMark(){
 marker={};if(win){KillTimer(win,markTimer);InvalidateRect(win,nullptr,FALSE);}
}
static bool trackingThumb=false;
static int thumbOffset=0;
static RECT thumb(){
 if(!docked||height<px(30)||offsets.empty()||offsets.back()<=height)return {};
 const auto extent=offsets.back();
 int h=max(px(24),int(height*double(height)/extent));
 int y=int(round(scrollY/(extent-height)*(height-h)));
 return {width-px(5),y,width-px(1),y+h};
}
static bool trackScroll(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==WM_CAPTURECHANGED||m==WM_CANCELMODE)trackingThumb=false;
 if(m==WM_LBUTTONUP&&trackingThumb){trackingThumb=false;ReleaseCapture();return true;}
 if(m!=WM_MOUSEMOVE&&m!=WM_LBUTTONDOWN)return false;
 if(!readable()||selecting||drag)return false;
 RECT r=thumb();
 if(IsRectEmpty(&r))return false;
 POINT pos{GET_X_LPARAM(l),GET_Y_LPARAM(l)};
 if(m==WM_LBUTTONDOWN&&pos.x>=width-px(6)&&GetKeyState(VK_CONTROL)>=0){
  trackingThumb=true;
  thumbOffset=pos.y>=r.top&&pos.y<r.bottom?pos.y-r.top:(r.bottom-r.top)/2;
  SetCapture(h);
 }
 if(!trackingThumb)return false;
 scrollY=double(pos.y-thumbOffset)*(offsets.back()-height)/max(1L,height-(r.bottom-r.top));
 request();SetTimer(h,reportTimer,110,nullptr);return true;
}
static void paintMark(HDC dc){
 RECT bar=thumb();
 if(!IsRectEmpty(&bar)){
  auto brush=CreateSolidBrush(RGB(212,216,222));
  auto old=SelectObject(dc,brush),pen=SelectObject(dc,GetStockObject(NULL_PEN));
  RoundRect(dc,bar.left,bar.top,bar.right,bar.bottom,px(4),px(4));
  SelectObject(dc,pen);SelectObject(dc,old);DeleteObject(brush);
 }
 if(stale||loading||failed)return;
 marks::paint(dc);
 int n=iArg(&marker,"page",0)-1;
 if(n<0||n>=int(pages.size())||!cache.count(n))return;
 auto r=box(n);
 const double k=scale();
 int x=r.left+int(clamp(nArg(&marker,"x"),0.,pages[n].w*1.)*k);
 int y=r.top+int(clamp(nArg(&marker,"y"),0.,pages[n].h*1.)*k);
 int w=max(px(8),int(clamp(nArg(&marker,"w"),0.,pages[n].w*1.)*k));
 HBRUSH brush=CreateSolidBrush(RGB(37,99,235));
 RECT line{x,y,x+w,y+px(2)};
 FillRect(dc,&line,brush);DeleteObject(brush);
}
static void citeAt(int page,double x,double y){
 if(stale||loading||failed)return;
 Json ev=Json::object();
 ev["reqId"]=to_string(GetTickCount64());ev["pdfPath"]=wideToUtf8(file.wstring());
 ev["page"]=page;ev["xPt"]=x;ev["yPt"]=y;ev["clientX"]=0;ev["clientY"]=0;
 emitEvent(g_app.editorWin,"editor.pointToCite",ev);
}
static void arm(const Json& p){
 pointCite=(sArg(&p,"armCite")=="toggle"?pointCite==nullptr:bArg(&p,"armCite"))?citeAt:nullptr;
 SetCursor(LoadCursorW(nullptr,pointCite?IDC_CROSS:IDC_ARROW));
}
static bool visit(const string& url){
 if(testing||(!url.starts_with("https://")&&!url.starts_with("http://"))||url.size()>2048||
    !all_of(url.begin(),url.end(),[](unsigned char c){return c>=33&&c<127&&c!='"'&&c!='<'&&c!='>'&&c!='\\';}))return false;
 return (INT_PTR)ShellExecuteW(win,L"open",utf8ToWide(url).c_str(),nullptr,nullptr,SW_SHOWNORMAL)>32;
}
static void place(const Json& p){
 if(!win||!docked)return;
 auto rc=p.get("rect");if(!rc)return;
 RECT parent{};GetClientRect(GetParent(win),&parent);
 int x=clamp(iArg(rc,"x"),0,int(parent.right)),y=clamp(iArg(rc,"y"),0,int(parent.bottom));
 int w=clamp(iArg(rc,"width"),0,int(parent.right)-x),h=clamp(iArg(rc,"height"),0,int(parent.bottom)-y);
 if(w<8||h<8||(p.get("cuts")&&p.get("cuts")->arr.size()>32)){
  stopDrag();
  ShowWindow(win,SW_HIDE);cache.clear();scheduled.clear();
  lock_guard g(mx);++epoch;jobs.clear();completed.clear();cv.notify_all();return;
 }
 bool hidden=!(GetWindowLongPtrW(win,GWL_STYLE)&WS_VISIBLE);
 int d=px(28);
 HRGN region=CreateRoundRectRgn(0,0,w+1,h+1,d,d);
 if(auto cuts=p.get("cuts");cuts&&cuts->type==Json::Array&&cuts->arr.size()<=32){
  for(auto& cut:cuts->arr){
   int x1=iArg(&cut,"x"),y1=iArg(&cut,"y"),x2=iArg(&cut,"right"),y2=iArg(&cut,"bottom");
   auto a=bArg(&cut,"rounded")?CreateRoundRectRgn(x1-1,y1-1,x2+2,y2+2,px(32),px(32)):CreateRectRgn(x1,y1,x2,y2);
   CombineRgn(region,region,a,RGN_DIFF);DeleteObject(a);
  }
 }
 if(!SetWindowRgn(win,region,FALSE))DeleteObject(region);
 SetWindowPos(win,HWND_TOP,x,y,w,h,SWP_NOACTIVATE|SWP_SHOWWINDOW);
 if(hidden)request();
 InvalidateRect(win,nullptr,FALSE);
}
// Keep PDFium's random access pinned to an immutable version without locking
// the application's output for the lifetime of the preview or retaining JS bytes.
static HANDLE snapshotFile(const wstring& path,uint64_t rev){
 HANDLE src=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_SEQUENTIAL_SCAN,nullptr);
 if(src==INVALID_HANDLE_VALUE)return src;
 LARGE_INTEGER len{};
 HANDLE dest=INVALID_HANDLE_VALUE;
 if(GetFileType(src)==FILE_TYPE_DISK&&GetFileSizeEx(src,&len)&&len.QuadPart>0&&len.QuadPart<=0xffffffffLL){
  auto tmp=profile/(L"preview-"+to_wstring(GetCurrentProcessId())+L"-"+to_wstring(rev)+L".tmp");
  dest=CreateFileW(tmp.c_str(),GENERIC_READ|GENERIC_WRITE|DELETE,0,nullptr,CREATE_NEW,
   FILE_ATTRIBUTE_TEMPORARY|FILE_FLAG_DELETE_ON_CLOSE|FILE_FLAG_RANDOM_ACCESS,nullptr);
  if(dest!=INVALID_HANDLE_VALUE){
   array<BYTE,65536> bytes;
   for(auto left=len.QuadPart;left>0;){
    DWORD got=0,wrote=0;
    if(rev!=revision.load()||!ReadFile(src,bytes.data(),DWORD(min<LONGLONG>(left,bytes.size())),&got,nullptr)||!got||
        !WriteFile(dest,bytes.data(),got,&wrote,nullptr)||wrote!=got){
     CloseHandle(dest);dest=INVALID_HANDLE_VALUE;break;
    }
    left-=got;
   }
  }
 }
 CloseHandle(src);return dest;
}
