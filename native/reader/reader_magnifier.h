// The dock uses the same page-space anchor and 2.5x crop as the embedded viewer.
// Only this thread owns the visible crop and its target rectangle.
static bool lensActive=false;
static shared_ptr<Frame> lensView;
static POINT lensPoint,lensPaintPoint;
static RECT lensPage,lensPaintPage;
static int lensIndex=-1;
static void resetLens(bool unpin=true){
 if(unpin)lensPinned=false;
 if(!lensActive)return;
 lensActive=false;++lensToken;
 lensView.reset();
 {lock_guard g(mx);lensResult.reset();erase_if(jobs,[](const Job& j){return j.lens!=0;});}
 if(win)InvalidateRect(win,nullptr,FALSE);
}
static void lensEvent(HWND h,UINT msg,WPARAM key,LPARAM l){
 if(msg==WM_KEYDOWN&&key==VK_ESCAPE){resetLens();
#ifdef TXL_READER_HOST
  SetTimer(h,reportTimer,90,nullptr);
#endif
  return;}
 if(msg==WM_MOUSELEAVE||msg==WM_SIZE||msg==WM_MOUSEWHEEL||msg==WM_MOUSEHWHEEL||
    msg==WM_LBUTTONDOWN||msg==WM_MBUTTONDOWN||msg==WM_SHOWWINDOW||msg==WM_CANCELMODE||
    (msg==WM_SYSKEYUP&&key==VK_MENU&&!lensPinned)){resetLens(false);return;}
 if(msg!=WM_MOUSEMOVE)return;
 POINT pt{GET_X_LPARAM(l),GET_Y_LPARAM(l)};
 if(!readable()||drag||selecting||
#ifdef TXL_READER_HOST
    pointCite||
#endif
    (!lensPinned&&GetKeyState(VK_MENU)>=0)){
  resetLens(false);return;
 }
 int n=pageAt(scrollY+pt.y);
 RECT b=box(n);
 if(!PtInRect(&b,pt)||b.right-b.left>400000||b.bottom-b.top>400000){resetLens(false);return;}
 if(lensActive&&n==lensIndex&&EqualRect(&b,&lensPage)&&pt.x==lensPoint.x&&pt.y==lensPoint.y)return;
 // Native device events request OS leave tracking. A private desktop
 // cannot move the user's pointer. The verifier sends both MOVE and
 // LEAVE explicitly, otherwise Windows immediately synthesizes LEAVE.
 if(!lensActive&&!(testing&&(InSendMessageEx(nullptr)&ISMEX_SEND))){
  TRACKMOUSEEVENT t{sizeof(t),TME_LEAVE,h,0};TrackMouseEvent(&t);
 }
 lensPoint=pt;lensPage=b;lensIndex=n;lensActive=true;
 Job j{n,min(896,px(224)),min(624,px(156))};
 j.lens=++lensToken;
 j.fullW=int(round((b.right-b.left)*2.5));j.fullH=int(round((b.bottom-b.top)*2.5));
 j.left=j.w/2-int(round((pt.x-b.left)*2.5));j.top=j.h/2-int(round((pt.y-b.top)*2.5));
 {lock_guard g(mx);
  erase_if(jobs,[](const Job& pending){return pending.lens!=0;});
  lensResult.reset();jobs.push_back(j);
 }
 cv.notify_one();
}
static void paintWithLens(HDC dc){
#ifdef TXL_READER_HOST
 paintMark(dc);
#endif
 if(!lensView||!readable()||lensView->page>=int(pages.size()))return;
 auto b=box(lensView->page);
 if(!EqualRect(&b,&lensPaintPage))return;
 auto& f=*lensView;
 int x=max(px(10),min(width-f.w-px(10),int(lensPaintPoint.x)+px(18)));
 int y=lensPaintPoint.y-f.h-px(18);
 if(y<px(10))y=lensPaintPoint.y+px(20);
 y=max(px(10),min(height-f.h-px(64),y));
 int saved=SaveDC(dc);if(!saved)return;
 auto edge=CreateRoundRectRgn(x-1,y-1,x+f.w+2,y+f.h+2,px(32),px(32));
 auto brush=CreateSolidBrush(RGB(204,211,222));FillRgn(dc,edge,brush);DeleteObject(brush);DeleteObject(edge);
 auto crop=CreateRoundRectRgn(x,y,x+f.w+1,y+f.h+1,px(32),px(32));
 SelectClipRgn(dc,crop);DeleteObject(crop);
 BITMAPINFO bi{};bi.bmiHeader={sizeof(BITMAPINFOHEADER),f.w,-f.h,1,32,BI_RGB};
 SetDIBitsToDevice(dc,x,y,f.w,f.h,0,0,0,f.h,f.rgb.data(),&bi,DIB_RGB_COLORS);
 auto pen=CreatePen(PS_SOLID,1,RGB(172,195,245));SelectObject(dc,pen);
 x+=f.w/2;y+=f.h/2;
 MoveToEx(dc,x-px(7),y,nullptr);LineTo(dc,x+px(7),y);
 MoveToEx(dc,x,y-px(7),nullptr);LineTo(dc,x,y+px(7));
 RestoreDC(dc,saved);DeleteObject(pen);
}
