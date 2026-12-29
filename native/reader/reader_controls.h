// One set of DPI-aware rectangles for painting, hit tests and hover labels.
namespace controls {
enum Action {None,Outline,Prev,Page,Next,Minus,Fit,Plus,Find,More,Earlier,Later,Close,Open,Whole,Full,Back,Loupe,Blank};
static bool focused=false,compact=false;
static WINDOWPLACEMENT placement{sizeof(WINDOWPLACEMENT)};
static LONG_PTR style;
static Action hot=None;
static constexpr UINT_PTR dockTimer=0x5962;
static ULONGLONG started=0;
static double from=1;
static double extent(){
 if(!started)return compact?0.:1.;
 double t=min(1.,(GetTickCount64()-started)/165.);
 return (compact?0.:1.)+(from-(compact?0.:1.))*pow(1.-t,3);
}
static void stopMotion(){
 if(started)KillTimer(win,dockTimer);
 started=0;
}
static void fold(bool value){
 if(compact==value)return;
 BOOL motion=FALSE;
 from=extent();compact=value;hot=None;
 stopMotion();
 if(SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION,0,&motion,0)&&motion&&
    SetTimer(win,dockTimer,15,nullptr))started=GetTickCount64();
 InvalidateRect(win,nullptr,FALSE);
}
static void tick(){
 if(GetTickCount64()-started>=165||focused||IsIconic(win))stopMotion();
 RECT r{0,max(0,height-px(90)),width,height};
 InvalidateRect(win,&r,FALSE);
}
static HFONT labelFont;
static int labelPx;
static bool numbering(){return GetWindowLongPtrW(edit,GWLP_USERDATA)!=0;}
static RECT searchBox(){
 int w=min(px(282),max(1,width-px(24))),x=max(0,width-w-px(12));
 return {x,px(10),x+w,px(10)+px(38)};
}
static void placeEdit(){
 if(!edit)return;
 auto b=searchBox();
 int inset=px(17);
 HDC dc=GetDC(edit);auto prev=SelectObject(dc,font);TEXTMETRICW metrics{};GetTextMetricsW(dc,&metrics);
 SelectObject(dc,prev);ReleaseDC(edit,dc);
 int line=max(px(16),int(metrics.tmHeight));
 MoveWindow(edit,b.left+inset,(b.top+b.bottom-line)/2,max(1L,b.right-b.left-inset-px(numbering()?49:115)),line,TRUE);
}
static void dismiss(){
 ShowWindow(edit,SW_HIDE);SetWindowLongPtrW(edit,GWLP_USERDATA,0);
 SetFocus(win);hit={};seekHit=missing=false;++searchEpoch;InvalidateRect(win,nullptr,FALSE);
}
static void fullScreen(){
#ifndef TXL_READER_HOST
 if(!focused){
  MONITORINFO m{sizeof(m)};
  if(!GetMonitorInfoW(MonitorFromWindow(win,MONITOR_DEFAULTTONEAREST),&m)||!GetWindowPlacement(win,&placement))return;
  style=GetWindowLongPtrW(win,GWL_STYLE);
  focused=true;dismiss();
  SetWindowLongPtrW(win,GWL_STYLE,style&~WS_OVERLAPPEDWINDOW);
  RECT r=m.rcMonitor;
  SetWindowPos(win,HWND_TOP,r.left,r.top,r.right-r.left,r.bottom-r.top,SWP_FRAMECHANGED|SWP_NOOWNERZORDER);
 }else{
  focused=false;SetWindowLongPtrW(win,GWL_STYLE,style);SetWindowPlacement(win,&placement);
  SetWindowPos(win,nullptr,0,0,0,0,SWP_NOZORDER|SWP_NOOWNERZORDER|SWP_NOSIZE|SWP_NOMOVE|SWP_FRAMECHANGED);
 }
 hot=None;request();InvalidateRect(win,nullptr,FALSE);
#endif
}
struct Strip {
 struct Item{Action id;RECT r;} items[12]{};
 int count=0;RECT r{};
 void add(Action a,int l,int x){items[count++]={a,{r.left+px(l),r.top,r.left+px(x),r.bottom}};}
 Action at(POINT p)const{
  if(!PtInRect(&r,p))return None;
  for(int i=0;i<count;++i)if(PtInRect(&items[i].r,p))return items[i].id;
  return Blank;
 }
};
static Strip dock(){
 Strip b;
 if(docked||focused||height<px(80)||width<px(92))return b;
 int len=width>=px(405)?386:width>=px(312)?294:width>=px(204)?186:86;
 // .emb-pdf-dock overrides the common 38/18 metrics to 36/14.
 int span=len==386?int(round(385.6*unit)):px(len);
 int left=(width-span)/2;
 b.r={left,height-px(14)-px(36),left+span,height-px(14)};
 if(compact&&!started&&width>=px(110)){
  b.r={(width-px(94))/2,height-px(14)-px(32),(width-px(94))/2+px(94),height-px(14)};
  b.add(Page,0,94);
 }else if(len==386){
  // Physical centres from the expanded embedded dock, in CSS pixels.
  b.add(Back,6,32);b.add(Prev,45,71);b.add(Page,71,120);b.add(Next,120,146);
  b.add(Minus,159,185);b.add(Fit,186,232);b.add(Plus,233,259);
  b.add(Find,272,298);b.add(Loupe,299,325);b.add(Outline,326,352);b.add(More,353,379);
 }else if(len==294){
  b.add(Prev,4,38);b.add(Page,38,113);b.add(Next,113,147);b.add(Minus,151,185);
  b.add(Plus,185,219);b.add(Find,221,255);b.add(More,255,289);
 }else if(len==186){
  b.add(Prev,3,33);b.add(Page,33,95);b.add(Next,95,125);b.add(Find,125,155);b.add(More,155,185);
 }else{b.add(Find,4,43);b.add(More,43,82);}
 return b;
}
static Strip search(){
 Strip b;if(!edit||!IsWindowVisible(edit)||width<px(142))return b;
 b.r=searchBox();
 int end=int(round((b.r.right-b.r.left)/unit))-4;
 if(!numbering()){
  if(hit.page>=0)b.add(Earlier,end-82,end-59);
  b.add(Later,hit.page>=0?end-59:end-82,end-36);
 }
 b.add(Close,end-32,end);return b;
}
static Action at(POINT p){
 auto a=search().at(p);if(a!=None)return a;
 if(compact&&width>=px(110)){
  RECT mini{(width-px(94))/2,height-px(14)-px(32),(width-px(94))/2+px(94),height-px(14)};
  return PtInRect(&mini,p)?Page:None;
 }
 return dock().at(p);
}
static const wchar_t* title(Action a){
 static const char* names[]={"","outline","previous","page","next","smaller","width","larger","find","more","previousHit","nextHit","close","choose","whole","focus","back","loupe",""};
 return word(names[a]);
}
static bool enabled(Action a){
 if(a==None||a==Blank)return false;
 if(a==Close||a==More||a==Open||a==Full)return true;
 if(a==Back&&trail.empty())return false;
 if(!readable())return false;
 return !((a==Prev&&current()==0)||(a==Next&&current()+1==int(pages.size()))||
    (a==Minus&&zoom<=.35)||(a==Plus&&zoom>=5.));
}
static void activate(Action a){
 if(!enabled(a))return;
 hot=None;
 switch(a){
 case Outline:onOutline();break;
 case Back:goBack();break;
 case Loupe:{bool on=!lensPinned;resetLens(true);lensPinned=on;break;}
 case Prev:case Next:jump(current()+(a==Prev?-1:1));break;
 case Page:case Find:focusSearch(a==Page);placeEdit();break;
 case Minus:case Plus:setZoom(zoom*(a==Minus?1/1.15:1.15),centerX(),height/2);break;
 case Fit:setZoom(zoom==1?unit/scale():1.,centerX(),height/2);break;
 case Whole:{
  int n=current();
  double z=min(pageWidthBudget()/pages[n].w,max(1,height-px(84))/pages[n].h)*zoom/scale();
  setZoom(z,centerX(),height/2);jump(n);break;
 }
 case Earlier:case Later:findText(a==Earlier);SetFocus(edit);break;
 case Close:dismiss();break;
 case Full:SendMessageW(win,WM_KEYDOWN,VK_F11,0);break;
 case Open:launch(choose(win));break;
 case More:{
  auto menu=CreatePopupMenu();if(!menu)break;
  for(auto k:{Open,Outline,Prev,Page,Next,Fit,Whole,Minus,Plus,Find,Full})
   AppendMenuW(menu,MF_STRING|(enabled(k)?0:MF_GRAYED),k,title(k));
  RECT r=dock().r;POINT q{r.right,r.top-px(5)};ClientToScreen(win,&q);
  int cmd=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_RIGHTALIGN|TPM_BOTTOMALIGN,q.x,q.y,0,win,nullptr);
  DestroyMenu(menu);if(cmd)activate(Action(cmd));break;
 }
 default:break;
 }
 InvalidateRect(win,nullptr,FALSE);
}
static void hover(POINT p){
 if(compact&&at(p)==Page){
  fold(false);
 }
 auto a=at(p);
 if(hot!=a){
  if(hot==None&&a!=None){TRACKMOUSEEVENT t{sizeof(t),TME_LEAVE,win,0};TrackMouseEvent(&t);}
  hot=a;InvalidateRect(win,nullptr,FALSE);
 }
 if(enabled(a))SetCursor(LoadCursorW(nullptr,IDC_HAND));
}
// Rounded vector strokes share the same optical centre as the page count.
static void symbol(Lens& lens,Action a,double cx,double cy,DWORD color){
 lens.shape(cx,cy,9,9,color,1,[&](double x,double y){
  x*=16./13.5;y*=16./13.5;
  auto length=[](double u,double v){return sqrt(u*u+v*v);};
  auto line=[&](double x1,double y1,double x2,double y2){
   double u=x2-x1,v=y2-y1,t=Lens::sat(((x-x1)*u+(y-y1)*v)/(u*u+v*v));
   return length(x-x1-u*t,y-y1-v*t);
  };
  switch(a){
   case Back:y=abs(y);return min(line(-5.5,0,5.5,0),line(-5.5,0,-1.1,4.4))-.72;
   case Prev:y=abs(y);return line(-2.8,0,1.8,4.5)-.72;
   case Next:y=abs(y);return line(2,0,-1.8,3.8)-.72;
   case Earlier:case Later:{double k=a==Earlier?1:-1;x=abs(x);return line(0,-2*k,4,2*k)-.72;}
   case Close:return min(line(-4.5,-4.5,4.5,4.5),line(4.5,-4.5,-4.5,4.5))-.68;
   case Minus:return line(-4.4,0,4.4,0)-.68;
   case Plus:return min(line(-4.4,0,4.4,0),line(0,-4.4,0,4.4))-.68;
   case Find:return min(abs(length(x+1.2,y+1.2)-4.5),line(2.2,2.2,5.8,5.8))-.72;
   case Loupe:return min({abs(length(x+1.1,y+1.1)-4.4),line(2.3,2.3,5.7,5.7),
       line(-2.7,-1.1,.5,-1.1),line(-1.1,-2.7,-1.1,.5)})-.72;
   case More:return length(min(abs(x),abs(abs(x)-4.8)),y)-1.15;
   case Outline:return min({line(-4.5,-6,1.3,-6),line(1.3,-6,5,-2.3),line(5,-2.3,5,6),line(5,6,-4.5,6),
      line(-4.5,6,-4.5,-6),line(1,-5.7,1,-2),line(1,-2,4.7,-2),line(-2.2,.8,2.4,.8),line(-2.2,3.4,1,3.4)})-.72;
   default:return 100.;
  }
 });
}
static void paintStrip(HDC dc,Strip b){
 if(!b.count)return;
 bool field=b.items[b.count-1].id==Close;
 if(!field&&started&&width>=px(110)){
  double t=extent();
  int w=px(94)+int(round((b.r.right-b.r.left-px(94))*t));
  b.r.left=(width-w)/2;b.r.right=b.r.left+w;b.r.top=b.r.bottom-px(32)-int(round((px(36)-px(32))*t));
  if(t<.48){b.count=1;b.items[0]={Page,b.r};}
  else for(int i=0;i<b.count;i++){
   auto& q=b.items[i].r;
   int left=int(round(width*.5+(q.left-width*.5)*t));
   q={left,b.r.top,left+int(round((q.right-q.left)*t)),b.r.bottom};
  }
 }
 double cy=(b.r.top+b.r.bottom)*.5;
 Lens lens(dc,b.r,field);
 if(field){
  auto inset=[&](int left,int right,bool input){
   if(right<=left)return;
   double half=(right-left)/(2*unit);
   lens.shape((left+right)*.5,cy,half+1,14,input&&GetFocus()==edit?0x2563eb:0x0f172a,
    input&&GetFocus()==edit?.45:.14,[&](double x,double y){
     double q=max(0.,abs(x)-max(0.,half-9)),v=max(0.,abs(y)-4.);
     return abs(sqrt(q*q+v*v)-8.5)-.5;
    });
  };
  inset(b.r.left+px(8),b.r.right-px(numbering()?40:98),true);
  if(!numbering())inset(b.r.right-px(86),b.r.right-px(40),false);
 }
 RECT hint{};const wchar_t* label=nullptr;
 for(int i=0;i<b.count;i++){
  auto [a,r]=b.items[i];
  double cx=(r.left+r.right)*.5;
  bool hover=(a==hot&&enabled(a))||(a==Loupe&&lensPinned);
  if(i&&!field&&(a==Minus||a==Find||a==Prev)){
   auto x=(b.items[i-1].r.right+r.left)*.5;
   lens.shape(x,cy,1,8,0x60718c,.20,[](double x,double y){return max(abs(x)-.4,abs(y)-7.5);});
  }
  if(hover&&!started){
   double half=(r.right-r.left)/(unit*2)-2;
   lens.shape(cx,cy,half,14,0x0f172a,.075,[&](double x,double y){
    x=max(0.,abs(x)-max(0.,half-13));return sqrt(x*x+y*y)-13;
   });
   if(!field&&a==hot){hint=r;label=title(a);}
  }
  if(a!=Page&&a!=Fit&&!(a==Later&&hit.page<0))symbol(lens,a,cx,cy,!enabled(a)?0xc2c8d2:hover?(a==Loupe&&lensPinned?0x2563eb:0x0d0f12):0x495469);
 }
 lens.finish();
 auto old=GetTextColor(dc);
 if(!labelFont||labelPx!=px(12)){
  if(labelFont)DeleteObject(labelFont);
  labelPx=px(12);
  labelFont=CreateFontW(-labelPx,0,0,0,FW_NORMAL,0,0,0,DEFAULT_CHARSET,0,0,ANTIALIASED_QUALITY,0,L"Segoe UI");
 }
 auto prior=SelectObject(dc,labelFont);
 for(int i=0;i<b.count;i++){
  auto [a,r]=b.items[i];
  if(a==Later&&hit.page<0){
   SetTextColor(dc,RGB(13,15,18));DrawTextW(dc,word("find"),-1,&r,DT_VCENTER|DT_CENTER|DT_SINGLELINE);continue;
  }
  if(a!=Page&&a!=Fit)continue;
  wstring s=a==Page?to_wstring(current()+1):to_wstring(int(round(scale()/unit*100)))+L"%";
  wstring suffix=a==Page?L" / "+to_wstring(pages.size()):L"";
  SIZE sz{},tail{};GetTextExtentPoint32W(dc,s.data(),int(s.size()),&sz);
  if(!suffix.empty())GetTextExtentPoint32W(dc,suffix.data(),int(suffix.size()),&tail);
  if(sz.cx+tail.cx>r.right-r.left-px(1)){suffix.clear();tail.cx=0;}
  r.left+=(r.right-r.left-sz.cx-tail.cx)/2;
  SetTextColor(dc,RGB(13,15,18));
  DrawTextW(dc,s.c_str(),-1,&r,DT_VCENTER|DT_SINGLELINE);
  if(!suffix.empty()){
   r.left+=sz.cx;SetTextColor(dc,compact?RGB(13,15,18):RGB(139,148,166));
   DrawTextW(dc,suffix.c_str(),-1,&r,DT_VCENTER|DT_SINGLELINE);
  }
 }
 if(label){
  SIZE sz{};GetTextExtentPoint32W(dc,label,lstrlenW(label),&sz);
  int w=min(width,int(sz.cx)+px(22)),left=clamp(int((hint.left+hint.right-w)/2),0,width-w);
  RECT tip{left,hint.top-px(40),left+w,hint.top-px(10)};
  Lens(dc,tip).finish();
  SetTextColor(dc,RGB(31,42,61));
  DrawTextW(dc,label,-1,&tip,DT_VCENTER|DT_CENTER|DT_SINGLELINE|DT_END_ELLIPSIS);
 }
 if(prior)SelectObject(dc,prior);
 SetTextColor(dc,old);
}
}
