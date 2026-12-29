// TeXline Reader. One document per process. All PDFium calls stay on the worker.

#ifndef TXL_READER_HOST
#define _UNICODE
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <shlobj.h>
#include <commdlg.h>
#include <bcrypt.h>
#include <atomic>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <memory>
#include <vector>
#include <string>
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <map>
#include <set>
#include "words.h"
#endif
using namespace std;
namespace fs=std::filesystem;
#include "pdfium_core.h"
using namespace texline_pdf;
struct Size {double w=595,h=842;};
// Jobs cap both device dimensions at 16000. Retain surrogate affinity
// in the two spare bits without a second copy of the document text.
struct Glyph {
 unsigned short left=0,top=0,right=0,bottom=0;
 RECT box()const{return {left&0x3fff,top,right,bottom};}
 bool high()const{return left&0x4000;}
 bool low()const{return left&0x8000;}
 void set(int l,int u,int r,int v,unsigned cp){
  left=clamp(min(l,r),0,16000)|(highUnit(cp)?0x4000:lowUnit(cp)?0x8000:0);
  top=clamp(min(u,v),0,16000);right=clamp(max(l,r),0,16000);bottom=clamp(max(u,v),0,16000);
 }
};
static_assert(sizeof(Glyph)==8);
struct Anchor {RECT bounds;int page;double top;string uri;};
struct Frame {int page,w,h;vector<DWORD> rgb;vector<Glyph> chars;vector<Anchor> links;};
struct Job{int page,w,h;
 unsigned lens=0;
 int left=0,top=0,fullW=0,fullH=0;
};
struct Match{int page=-1,index=-1,len=0;};
struct TextRange {
 int page=-1,first=0,lastPage=-1,last=0;
 bool includes(int n)const{return page>=0&&n>=page&&n<=lastPage;}
};
static TextRange orderedRange(int a,int i,int b,int j){
 if(a<0||i<0||b<0||j<0)return {};
 if(b<a||(a==b&&j<i))return {b,j,a,i};
 return {a,i,b,j};
}
struct CopyTask {
 TextRange range;
 DWORD clipboard=0;
 unsigned long long token=0;
 wstring text;
};
static atomic<unsigned long long> copyEpoch;
static CopyTask queuedCopy,finishedCopy;
struct Bookmark{wstring title;int page;};
constexpr UINT update=WM_APP+12;
static HWND win,edit;static WNDPROC oldEdit;
static fs::path file,profile,exe;
static bool testing=false;
static atomic<bool> done;
static atomic<int> epoch,searchEpoch;
static mutex mx;
static condition_variable cv;
static vector<Job> jobs;
static vector<shared_ptr<Frame>> completed;
static vector<Size> sizesIn;
static vector<Bookmark> outlineIn;
static bool errorIn=false,requested=false;
static wstring query;
static Match startAt,result;
static bool backwards;
static int resultSeq,requestedSeq;
static HANDLE handle;
static int readBlock(H h,U pos,unsigned char* data,U count){
 DWORD got=0;LARGE_INTEGER at{};at.QuadPart=pos;
 return SetFilePointerEx(h,at,nullptr,FILE_BEGIN)&&ReadFile(h,data,count,&got,nullptr)&&got==count;
}
static void notify(){PostMessageW(win,update,0,0);}
static void fail(){lock_guard l(mx);errorIn=true;notify();}
static void outlines(H d,H parent,int depth,vector<Bookmark>& list,set<H>& seen){
 if(depth>12)return;
 for(auto b=pdf.Bookmark_GetFirstChild(d,parent);b && !done && seen.size()<1024;b=pdf.Bookmark_GetNextSibling(d,b)){
  if(!seen.insert(b).second)return;
  auto dest=pdf.Bookmark_GetDest(d,b);
  int page=dest?pdf.Dest_GetDestPageIndex(d,dest):-1;
  wchar_t buf[256]={};
  if(page>=0 && pdf.Bookmark_GetTitle(b,buf,sizeof(buf))>2){buf[255]=0;list.push_back({wstring(depth*2,L' ')+buf,page});}
  outlines(d,b,depth+1,list,seen);
 }
}
// One outstanding crop, on the existing PDFium worker, after visible pages.
static atomic<unsigned> lensToken;
static constexpr UINT lensReady=WM_APP+103;
static shared_ptr<Frame> lensResult;
static void renderLens(H d,const Job& j,int rev){
 struct Request{unsigned token;int generation;} req{j.lens,rev};
 Pause pause={1,[](Pause* p)->int{
  auto& r=*static_cast<Request*>(p->data);
  return done||r.token!=lensToken||r.generation!=epoch;
 },&req};
 if(pause.stop(&pause))return;
 ScopedPage page(d,j.page);if(!page.page)return;
 auto f=make_shared<Frame>();f->page=j.page;f->w=j.w;f->h=j.h;
 f->rgb.assign(size_t(j.w)*j.h,0xffffffff);
 if(!raster(page.page,f->rgb.data(),j.w,j.h,j.left,j.top,j.fullW,j.fullH,pause))return;
 lock_guard l(mx);
 if(!pause.stop(&pause)){lensResult=move(f);PostMessageW(win,lensReady,j.lens,0);}
}
static shared_ptr<Frame> render(H d,Job j,int rev){
 ScopedPage page(d,j.page); if(!page.page)return {};
 auto f=make_shared<Frame>();f->page=j.page;f->w=j.w;f->h=j.h;
 f->rgb.assign(size_t(j.w)*j.h,0xffffffff);
 Pause pause={1,[](Pause* p)->int{return done||epoch!=*static_cast<int*>(p->data);},&rev};
 if(!raster(page.page,f->rgb.data(),j.w,j.h,0,0,j.w,j.h,pause))return {};
 int pos=0;H link;
 while(pos<4096&&pdf.Link_Enumerate(page.page,&pos,&link)){
  if(pause.stop(&pause))return {};
  H dest=pdf.Link_GetDest(d,link);string uri;
  if(!dest){
   H action=pdf.Link_GetAction(link);
   if(action&&pdf.Action_GetType(action)==1)dest=pdf.Action_GetDest(d,action);
#ifdef TXL_READER_HOST
   if(action&&pdf.Action_GetType(action)==3){
    char buf[4096]={};auto len=pdf.Action_GetURIPath(d,action,buf,sizeof(buf));
    if(len>1&&len<=sizeof(buf)&&!buf[len-1]){
     string s(buf,len-1);
     if((s.starts_with("https://")||s.starts_with("http://"))&&
        none_of(s.begin(),s.end(),[](unsigned char c){return c<=32||c==127||c=='\\'||c=='"';}))uri=move(s);
    }
   }
#endif
  }
  RectF r{};if((!dest&&uri.empty())||!pdf.Link_GetAnnotRect(link,&r))continue;
  int target=dest?pdf.Dest_GetDestPageIndex(d,dest):-1,a,b,c,e;
  if((dest&&(target<0||target>=pdf.GetPageCount(d)))||!pdf.PageToDevice(page.page,0,0,j.w,j.h,0,r.left,r.bottom,&a,&b)
      ||!pdf.PageToDevice(page.page,0,0,j.w,j.h,0,r.right,r.top,&c,&e))continue;
  int x=0,y=0,z=0;float left=0,top=0,k=0;
  bool located=dest&&pdf.Dest_GetLocationInPage(dest,&x,&y,&z,&left,&top,&k);
  f->links.push_back({{min(a,c),min(b,e),max(a,c),max(b,e)},target,located&&y&&isfinite(top)?double(top):-1.,move(uri)});
 }
 if(auto t=page.load()){
  int n=clamp(pdf.Text_CountChars(t),0,262144);f->chars.reserve(n);
  TextUnits units(d,t);
  for(int i=0;i<n;i++){
   if((i&127)==0&&pause.stop(&pause))return {};
   double a,b,c,e;int l,r,u,v;Glyph g{};unsigned cp=units(i);
   RectF loose{};
   bool valid=pdf.Text_GetLooseCharBox(t,i,&loose)&&loose.right>loose.left&&loose.top>loose.bottom;
   if(valid){a=loose.left;b=loose.right;c=loose.bottom;e=loose.top;}
   if(cp!=10&&cp!=13&&(valid||pdf.Text_GetCharBox(t,i,&a,&b,&c,&e))
      &&isfinite(a)&&isfinite(b)&&isfinite(c)&&isfinite(e)
      &&pdf.PageToDevice(page.page,0,0,j.w,j.h,0,a,c,&l,&v)
      &&pdf.PageToDevice(page.page,0,0,j.w,j.h,0,b,e,&r,&u))
     g.set(l,u,r,v,cp);
   f->chars.push_back(g);
  }
 }
 return f;
}
#ifdef TXL_READER_HOST
static atomic<bool> restart;
static bool interrupted(){return done||restart;}
#else
static bool interrupted(){return done;}
#endif
// Read at most one page per pass. Rendering keeps priority and the host's
// PDFium lock is released between pages, even for Select All.
static bool appendPage(H doc,CopyTask& task){
 auto& r=task.range;
 ScopedPage pg(doc,r.page);
 if(!pg.page||!pg.load())return false;
 int n=pdf.Text_CountChars(pg.text);
 if(n<0)return false;
 auto& out=task.text;
 bool first=true;
 return readTextRange(n,r.first,r.page==r.lastPage?r.last:n-1,
  TextUnits(doc,pg.text),[&](wchar_t c,int i){
   if((i&255)==0&&(interrupted()||task.token!=copyEpoch))return false;
   if(out.size()>=16*1024*1024)return false; // Abort instead of copying a truncated document.
   if(first&&!out.empty()&&out.back()!=L'\n'&&c!=L'\r'&&c!=L'\n')out+=L"\r\n";
   first=false;
   if(c==L'\n'&&!out.empty()&&out.back()==L'\r')out+=c;
   else if(c==L'\n')out+=L"\r\n";
   else{if(!out.empty()&&out.back()==L'\r')out+=L'\n';out+=c;}
   return true;
  });
}
static bool spaceUnit(wchar_t c){return c==L'\r'||c==L'\n'||c==L'\t'||c==L' '||c==0xa0||c==0x3000;}
static Match searchPage(H text,int page,const wstring& needle,Match from,bool reverse,int seq,H doc=nullptr){
 int count=pdf.Text_CountChars(text);
 if(count<=0||count>2*1024*1024)return {};
 wstring s;vector<int> index;
 s.reserve(count);index.reserve(count);
 if(!readTextRange(count,0,count-1,TextUnits(doc,text),[&](wchar_t c,int i){
  if((i&255)==0&&(seq!=searchEpoch||interrupted()))return false;
  if(spaceUnit(c)){if(!s.empty()&&s.back()==L' ')return true;c=L' ';}
  index.push_back(i);s+=c;return true;
 }))return {};
 int begin=0,end=int(index.size());
 if(from.index>=0){
  int bound=reverse?from.index:from.index+from.len;
  int pos=int(lower_bound(index.begin(),index.end(),bound)-index.begin());
  if(reverse)end=pos;else begin=pos;
 }
 if(end-begin<int(needle.size()))return {};
 int k=FindStringOrdinal(reverse?FIND_FROMEND:FIND_FROMSTART,s.data()+begin,end-begin,needle.data(),int(needle.size()),TRUE);
 if(k<0)return {};
 k+=begin;
 return {page,index[k],index[k+needle.size()-1]-index[k]+1};
}
static void worker(){
 try{
  LARGE_INTEGER len{};
  if(!GetFileSizeEx(handle,&len)||len.QuadPart<=0||len.QuadPart>0xffffffffLL){fail();return;}
  FileAccess access{len.LowPart,readBlock,handle};
#ifdef TXL_READER_HOST
  unique_lock gate(native_preview::serial);
  if(interrupted())return;
  if(!native_preview::init()){fail();return;}
  ++native_preview::readerLeases;
  struct Lease {
    unique_lock<mutex>& gate;
    ~Lease(){if(!gate.owns_lock())gate.lock();--native_preview::readerLeases;native_preview::collect();}
  } lease{gate};
#else
  pdf.InitLibrary();
#endif
  auto doc=pdf.LoadCustomDocument(&access,nullptr);
  int count=doc?pdf.GetPageCount(doc):0;
  if(count<=0||count>100000){fail();if(doc)pdf.CloseDocument(doc);
#ifndef TXL_READER_HOST
    pdf.DestroyLibrary();
#endif
    return;}
  vector<Size> sizes(count);
  auto measure=[&](int n){Size s;if(pdf.GetPageSizeByIndex(doc,n,&s.w,&s.h)&&s.w>1&&s.h>1&&s.w<100000&&s.h<100000)sizes[n]=s;};
  measure(0);fill(sizes.begin()+1,sizes.end(),sizes[0]);
  {lock_guard l(mx);sizesIn=sizes;}notify();
  int nextSize=1,findSeq=0,step=0;bool searching=false,reverse=false,first=true,needOutline=true;
  Match from;wstring needle;CopyTask copying;
  while(!interrupted()){
#ifdef TXL_READER_HOST
   gate.unlock();
#endif
   Job j{-1};int rev=0;
   {
    unique_lock l(mx);
    cv.wait(l,[&]{return interrupted()||!jobs.empty()||requested||queuedCopy.token||copying.token||(!first&&(nextSize<count||searching||needOutline));});
    if(interrupted())break;
    if(queuedCopy.token){copying=move(queuedCopy);queuedCopy={};}
    if(requested){requested=false;needle=query;from=startAt;reverse=backwards;findSeq=requestedSeq;searching=!needle.empty();step=0;}
    if(!jobs.empty()){j=jobs.front();jobs.erase(jobs.begin());rev=epoch;}
   }
#ifdef TXL_READER_HOST
   gate.lock();
   if(interrupted())break;
#endif
   if(j.page>=0){
    if(j.lens){renderLens(doc,j,rev);continue;}
    auto frame=render(doc,j,rev);
#ifdef TXL_READER_HOST
    gate.unlock();
#endif
    if(frame&&rev==epoch){
     unique_lock l(mx);cv.wait(l,[&]{return completed.empty()||interrupted()||rev!=epoch;});
     if(!interrupted()&&rev==epoch){completed.push_back(frame);notify();}
    }else if(!frame&&rev==epoch&&!interrupted()){fail();break;}
#ifdef TXL_READER_HOST
    gate.lock();
#endif
    first=false;continue;
   }
   if(copying.token){
    auto& r=copying.range;
    if(copying.token!=copyEpoch||r.page<0||r.lastPage>=count){copying={};continue;}
    bool ok=appendPage(doc,copying);
    if(ok&&r.page<r.lastPage){++r.page;r.first=0;continue;}
    if(!ok)copying.text.clear();
    if(!copying.text.empty()&&copying.text.back()==L'\r')copying.text+=L'\n';
    {lock_guard l(mx);if(!interrupted()&&copying.token==copyEpoch){finishedCopy=move(copying);notify();}}
    copying={};
   }else if(searching){
    if(findSeq!=searchEpoch){searching=false;continue;}
    int n=(from.page+(reverse?-step:step)+count)%count;
    ScopedPage pg(doc,n);Match hit;
    if(pg.page&&pg.load())hit=searchPage(pg.text,n,needle,step?Match{}:from,reverse,findSeq,doc);
    if(hit.index>=0||++step>=count+(from.index>=0)){lock_guard l(mx);result=hit;resultSeq=findSeq;searching=false;notify();}
   }else if(nextSize<count){
    measure(nextSize++);
    if(nextSize==count){lock_guard l(mx);sizesIn=sizes;notify();}
   }else if(needOutline){vector<Bookmark> list;set<H> seen;outlines(doc,nullptr,0,list,seen);lock_guard l(mx);outlineIn=move(list);needOutline=false;notify();}
  }
#ifdef TXL_READER_HOST
  if(!gate.owns_lock())gate.lock();
#endif
  pdf.CloseDocument(doc);
#ifndef TXL_READER_HOST
  pdf.DestroyLibrary();
#endif
 }catch(...){fail();}
}

static vector<Size> pages;
static vector<double> offsets;
static vector<Bookmark> toc;
static map<int,shared_ptr<Frame>> cache;
static double scrollY,panX,zoom=1,unit=1;
static int width,height,selected=-1,anchor=-1,endPage=-1,endChar=-1;
static constexpr UINT_PTR selectionTimer=0x5948;
static bool autoScrolling=false;
static TextRange selectionRange(){return orderedRange(selected,anchor,endPage,endChar);}
static bool selecting=false,drag=false,failed=false,missing=false,seekHit=false;
static POINT prevPoint{};
static wstring lastQuery,positionKey;
static Match hit;
static HFONT font;
static int px(int i){return int(round(i*unit));}
#ifndef TXL_READER_HOST
static constexpr bool docked=false;
#endif
// Same logical scroll gutter, fit padding and page gap as .emb-pdf-scroll.
static double viewportW(){return width-(docked?6.*unit:0.);}
static double pageWidthBudget(){return max(1.,viewportW()-(docked?12.*unit:px(40)));}
static int pageTop(){return docked?0:px(9);}
static double scale(){return pages.empty()?1:pageWidthBudget()*zoom/pages[0].w;}
static int pageAt(double y){
 return clamp(int(upper_bound(offsets.begin(),offsets.end(),y)-offsets.begin())-1,0,max(0,int(pages.size())-1));
}
static int current(){return pageAt(scrollY+height*.5);}
static RECT box(int n){
 int w=max(1,int(round(pages[n].w*scale()))),h=max(1,int(round(pages[n].h*scale())));
 int left=int(floor((viewportW()-w)/2.))-int(round(panX)),y=int(round(offsets[n]-scrollY));
 return {left,y,left+w,y+h};
}
static Job job(int n){
 auto r=box(n);double w=r.right-r.left,h=r.bottom-r.top;
 double f=min({1.,sqrt(6000000/(w*h)),16000/w,16000/h});
 return {n,max(1,int(w*f)),max(1,int(h*f))};
}
static void layout(){
 offsets.assign(1,pageTop());double k=scale();
 for(auto s:pages)offsets.push_back(offsets.back()+s.h*k+px(docked?12:10));
 if(docked&&!pages.empty())offsets.back()+=px(68)-px(12);
}
#ifdef TXL_READER_HOST
static bool stale=false,loading=false;
static void (*paintExtras)(HDC)=nullptr;
static bool (*openUri)(const string&)=nullptr;
static void (*pointCite)(int,double,double)=nullptr;
static double restorePage=-1;
#endif
static vector<Job> scheduled;
static void request(){
#ifdef TXL_READER_HOST
 if(loading||!(GetWindowLongPtrW(win,GWL_STYLE)&WS_VISIBLE))return;
#endif
 if(pages.empty()||width<=0||height<=0)return;
 scrollY=clamp(scrollY,0.,max(0.,offsets.back()-height+(docked?0:px(64))));
 int center=current();
 // The scroll gutter is not paper. A page which fits cannot be panned
 // when the reading center is reapplied after compilation.
 double overflow=scale()*pages[center].w-viewportW();
 double xmax=overflow>0?overflow/2+px(16):0.;
 panX=clamp(panX,-xmax,xmax);
 int first=pageAt(scrollY),last=min(pageAt(scrollY+height),first+31);
 int lo=max(0,first-1),hi=min(int(pages.size())-1,last+1);
 vector<Job> wanted;
 size_t budget=0;
 auto add=[&](int n){
  Job j=job(n);
  size_t bytes=size_t(j.w)*j.h*4;
  if(budget+bytes>48*1024*1024)return;
  budget+=bytes;wanted.push_back(j);
 };
 add(center);
 for(int i=first;i<=last;i++)if(i!=center)add(i);
 if(hi>last)add(hi);
 if(lo<first)add(lo);
 for(auto it=cache.begin();it!=cache.end();){
  if(none_of(wanted.begin(),wanted.end(),[&](Job j){return j.page==it->first;}))it=cache.erase(it);else ++it;
 }
 if(!equal(wanted.begin(),wanted.end(),scheduled.begin(),scheduled.end(),[](Job a,Job b){return a.page==b.page&&a.w==b.w&&a.h==b.h;})){
  scheduled=wanted;
  lock_guard l(mx);++epoch;jobs.clear();
  for(auto j:wanted)if(
#ifdef TXL_READER_HOST
    stale||
#endif
    !cache.count(j.page)||cache[j.page]->w!=j.w||cache[j.page]->h!=j.h)jobs.push_back(j);
  cv.notify_all();
 }
 InvalidateRect(win,nullptr,FALSE);
}
static int centerX(){return int(viewportW()/2);}
struct Visit {int page;double y,ratio,x;};
static vector<Visit> trail;
static void remember(){
 if(pages.empty())return;
 int n=pageAt(scrollY);
 if(trail.size()==32)trail.erase(trail.begin());
 trail.push_back({n,(scrollY-offsets[n])/scale(),zoom,panX/scale()});
}
static void goBack(){
 if(trail.empty()||pages.empty())return;
 auto v=trail.back();trail.pop_back();
 if(v.page>=int(pages.size()))return;
 zoom=v.ratio;layout();panX=v.x*scale();scrollY=offsets[v.page]+v.y*scale();request();
}
static void jump(int n){
 if(n>=0&&n<(int)pages.size()){remember();scrollY=offsets[n]-pageTop();request();}
}
static void setZoom(double value,int x,int y){
 if(pages.empty())return;
 int n=pageAt(scrollY+y);double old=scale(),dy=(scrollY+y-offsets[n])/old;
 zoom=clamp(value,.35,5.);
 layout();scrollY=offsets[n]+dy*scale()-y;panX=(panX+x-centerX())*scale()/old+centerX()-x;request();
}
static void savePosition(bool write){
 if(positionKey.empty())return;
 error_code ec;auto path=profile/L"Reader";
 if(write){if(pages.empty()||failed)return;fs::create_directories(path,ec);if(ec)return;}
 auto target=path/positionKey;
 if(!write){
  double a,b;if(ifstream(target)>>a>>b && isfinite(a)&&a>=0&&a<=100000&&b>=.35&&b<=5){
   zoom=b;layout();int n=clamp(int(a),0,int(pages.size())-1);
   scrollY=offsets[n]+(a-n)*(offsets[n+1]-offsets[n]);
  }return;
 }
 int n=pageAt(scrollY);
 ofstream(target)<<setprecision(16)<<n+max(0.,scrollY-offsets[n])/(offsets[n+1]-offsets[n])<<' '<<zoom;
 vector<pair<fs::file_time_type,fs::path>> entries;
 for(fs::directory_iterator i(path,ec),e;!ec&&i!=e;i.increment(ec)){
  auto name=i->path().filename().wstring();
  if(name.size()==64&&name.find_first_not_of(L"0123456789abcdef")==wstring::npos&&i->is_regular_file(ec))entries.emplace_back(i->last_write_time(ec),i->path());
 }
 sort(entries.rbegin(),entries.rend());
 for(size_t i=64;i<entries.size();i++)fs::remove(entries[i].second,ec);
}
static void stopDrag(){
 if(autoScrolling)KillTimer(win,selectionTimer);
 autoScrolling=selecting=drag=false;
 if(GetCapture()==win)ReleaseCapture();
}
static void resetReaderInput(){
#ifdef TXL_READER_HOST
 pointCite=nullptr;
#endif
 stopDrag();selected=anchor=endPage=endChar=-1;
 hit={};seekHit=missing=false;
 lock_guard guard(mx);++copyEpoch;++searchEpoch;
 queuedCopy={};finishedCopy={};requested=false;resultSeq=0;
}
static bool readable(){
#ifdef TXL_READER_HOST
 if(loading||stale)return false;
#endif
 return !failed&&!pages.empty();
}
namespace controls{static void placeEdit();static void dismiss();}
static void focusSearch(bool number){
 stopDrag();
 SetWindowLongPtrW(edit,GWLP_USERDATA,number);
 SetWindowTextW(edit,number?L"":lastQuery.c_str());
 SendMessageW(edit,EM_SETCUEBANNER,TRUE,(LPARAM)(number?word("page"):word("find")));
 controls::placeEdit();
 InvalidateRect(win,nullptr,FALSE);ShowWindow(edit,SW_SHOW);SetFocus(edit);SendMessageW(edit,EM_SETSEL,0,-1);
}
static void findText(bool rev){
 if(!readable())return;
 wchar_t buf[257]{};GetWindowTextW(edit,buf,257);
 if(GetWindowLongPtrW(edit,GWLP_USERDATA)){wchar_t* end=nullptr;long n=wcstol(buf,&end,10);
  if(n<1||n>long(pages.size())||!end||*end){SendMessageW(edit,EM_SETSEL,0,-1);return;}
  controls::dismiss();jump(int(n)-1);return;}
 wstring normalized;
 for(auto c:buf){
  if(!c)break;
  if(spaceUnit(c)){if(normalized.empty()||normalized.back()==L' ')continue;c=L' ';}
  normalized+=c;
 }
 if(!normalized.empty()&&normalized.back()==L' ')normalized.pop_back();
 if(normalized.empty()){hit={};seekHit=missing=false;++searchEpoch;InvalidateRect(win,nullptr,FALSE);return;}
 stopDrag();
 lock_guard l(mx);
 startAt=(lastQuery==buf&&hit.page>=0)?hit:Match{current(),-1,0};
 if(lastQuery!=buf)hit={};
 seekHit=missing=false;query=move(normalized);lastQuery=buf;backwards=rev;requestedSeq=++searchEpoch;requested=true;cv.notify_one();
}
static LRESULT CALLBACK searchProc(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==WM_KEYDOWN&&GetKeyState(VK_CONTROL)<0&&(w=='F'||w=='G'||w=='W'||w=='O')){
  SendMessageW(win,m,w,l);return 0;
 }
 if(m==WM_KEYDOWN&&(w==VK_F11||w==VK_F3)){SendMessageW(win,m,w,l);return 0;}
 if(m==WM_KEYDOWN&&w==VK_RETURN){findText(GetKeyState(VK_SHIFT)<0);return 0;}
 if(m==WM_KEYDOWN&&w==VK_ESCAPE){controls::dismiss();return 0;}
 if(m==WM_KEYDOWN&&w=='A'&&GetKeyState(VK_CONTROL)<0){SendMessageW(h,EM_SETSEL,0,-1);return 0;}
 if(m==WM_CHAR&&(w==VK_ESCAPE||w==VK_RETURN))return 0;
 return CallWindowProcW(oldEdit,h,m,w,l);
}
static void onOutline(){
 HMENU menu=CreatePopupMenu();int i=0;
 if(toc.empty())AppendMenuW(menu,MF_GRAYED,0,word("noOutline"));
 for(auto &b:toc){wstring s;for(wchar_t ch:b.title){s+=ch;if(ch=='&')s+=ch;}AppendMenuW(menu,MF_STRING,++i,s.c_str());}
 POINT p{width/2-px(130),height-px(72)};ClientToScreen(win,&p);
 int k=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_BOTTOMALIGN,p.x,p.y,0,win,nullptr);DestroyMenu(menu);
 if(k>0&&k<=i)jump(toc[k-1].page);
}
static void launch(const wstring &name){
 if(name.empty()||name.find(L'"')!=wstring::npos||_wcsicmp(fs::path(name).extension().c_str(),L".pdf"))return;
 wstring cmd=L"\""+exe.wstring()+L"\" \""+name+L"\""+(en?L" --en":L" --zh");
 STARTUPINFOW si{sizeof(si)};PROCESS_INFORMATION pi{};
 if(CreateProcessW(exe.c_str(),cmd.data(),nullptr,nullptr,FALSE,0,nullptr,exe.parent_path().c_str(),&si,&pi)){
  CloseHandle(pi.hThread);CloseHandle(pi.hProcess);
 }
}
static wstring choose(HWND parent){
 wchar_t buf[32768]={};OPENFILENAMEW of{sizeof(of)};of.hwndOwner=parent;of.lpstrFilter=L"PDF\0*.pdf\0";of.lpstrFile=buf;of.nMaxFile=32768;
 of.Flags=OFN_FILEMUSTEXIST|OFN_EXPLORER|OFN_NOCHANGEDIR;
 return GetOpenFileNameW(&of)?buf:L"";
}
static int charAt(int n,POINT p){
 if(!cache.count(n))return -1;
 auto& f=*cache[n];auto r=box(n);
 int x=MulDiv(p.x-r.left,f.w,r.right-r.left),y=MulDiv(p.y-r.top,f.h,r.bottom-r.top);
 int k=-1;double best=selecting?1e30:pow(px(9),2);
 for(int i=0;i<(int)f.chars.size();i++){
  auto b=f.chars[i].box();if(IsRectEmpty(&b))continue;
  double dx=max({0L,b.left-x,x-b.right}),dy=max({0L,b.top-y,y-b.bottom});
  double dist=dx*dx+4*dy*dy;if(dist<best){best=dist;k=i;if(!dist)break;}
 }return k;
}
static void extendSelection(POINT p){
 if(!selecting||!readable())return;
 prevPoint=p;
 int edge=min(px(24),height/4);
 bool outside=(p.y<edge&&scrollY>0)||(p.y>=height-edge&&scrollY+height<offsets.back());
 if(outside&&!autoScrolling)autoScrolling=SetTimer(win,selectionTimer,24,nullptr)!=0;
 if(!outside&&autoScrolling){KillTimer(win,selectionTimer);autoScrolling=false;}
 p.y=clamp<LONG>(p.y,0,max(0,height-1));
 int n=pageAt(scrollY+p.y);
 if(!cache.count(n)){
  // Wait for the worker's update to resume. Never run past an unpainted
  // page while the pointer is held motionless outside the client.
  if(autoScrolling){KillTimer(win,selectionTimer);autoScrolling=false;}
  return;
 }
 int k=charAt(n,p);
 if(k<0&&n!=selected)k=n>selected?INT_MAX:0;
 if(k<0||(endPage==n&&endChar==k))return;
 endPage=n;endChar=k;InvalidateRect(win,nullptr,FALSE);
}
static void scrollSelection(){
 if(!autoScrolling||!selecting||!readable())return;
 int edge=min(px(24),height/4);
 int delta=prevPoint.y<edge?prevPoint.y-edge:prevPoint.y-height+edge+1;
 scrollY+=clamp(delta,-px(56),px(56));request();extendSelection(prevPoint);
}
static void selectAllText(){
 if(!readable())return;
 resetReaderInput();
 selected=anchor=0;endPage=int(pages.size())-1;endChar=INT_MAX;
 InvalidateRect(win,nullptr,FALSE);
}
static void copySelection(){
 if(!readable())return;
 auto r=selectionRange();
 if(r.page<0||r.lastPage>=int(pages.size()))return;
 auto sequence=GetClipboardSequenceNumber();
 lock_guard guard(mx);
 queuedCopy={r,sequence,++copyEpoch,{}};finishedCopy={};cv.notify_one();
}
static void publishCopy(const CopyTask& task){
 auto& s=task.text;
 if(!task.token||task.token!=copyEpoch||!readable())return;
 if(s.empty()||!OpenClipboard(win)){MessageBeep(MB_OK);return;}
 if(task.clipboard!=GetClipboardSequenceNumber()){CloseClipboard();return;}
 size_t bytes=(s.size()+1)*sizeof(wchar_t);
 HGLOBAL h=GlobalAlloc(GMEM_MOVEABLE,bytes);
 if(h){auto p=GlobalLock(h);if(p){memcpy(p,s.c_str(),bytes);GlobalUnlock(h);if(EmptyClipboard()&&SetClipboardData(CF_UNICODETEXT,h))h=nullptr;}if(h)GlobalFree(h);}
 CloseClipboard();
}
// Temporary DIB sampling the control footprint and its penumbra from the
// finished page. No desktop capture or idle timer.
// Same 129 normalized samples as src/ui/liquidGlass.ts snellProfile().
static double refract(double u){
 struct Profile {
  float table[129]{};double peak=1e-5;
  Profile(){
   for(int i=0;i<=128;i++){
    double t=(1-i/128.)*.85,p=2.15,z=max(.01,1-pow(t,p));
    double th=atan(pow(t,p-1)/pow(z,(p-1)/p));
    double m=(1.05+pow(z,1/p))*tan(th-asin(sin(th)/1.5));
    table[i]=float(m);peak=max(m,peak);
   }
  }
 };
 static const Profile profile;
 int k=min(127,int(u*128));double f=u*128-k;
 return ((1-f)*profile.table[k]+f*profile.table[k+1])/profile.peak;
}
struct Lens {
 HDC dc,tmp=nullptr;
 HBITMAP bmp=nullptr;
 HGDIOBJ old=nullptr;
 DWORD* bits=nullptr;
 int x0,y0,w,h;
 static double sat(double x){return clamp(x,0.,1.);}
 // Packed RGB in a BGRX DIB, not COLORREF.
 static DWORD mix(DWORD a,DWORD b,double t){
  unsigned f=unsigned(sat(t)*256+.5);
  constexpr unsigned rb=0xff00ff,g=0xff00;
  return ((((a&rb)*(256-f)+(b&rb)*f)>>8)&rb)|((((a&g)*(256-f)+(b&g)*f)>>8)&g);
 }
 Lens(HDC target,RECT r,bool field=false):dc(target){
  int pad=px(24);
  x0=max(0L,r.left-pad);y0=max(0L,r.top-pad);
  w=min<LONG>(width,r.right+pad)-x0;h=min<LONG>(height,r.bottom+pad)-y0;
  if(w<=0||h<=0||r.right<=r.left||r.bottom<=r.top)return;
  BITMAPINFO info{};info.bmiHeader={sizeof(BITMAPINFOHEADER),w,-h,1,32,BI_RGB};
  tmp=CreateCompatibleDC(dc);if(!tmp)return;
  bmp=CreateDIBSection(dc,&info,DIB_RGB_COLORS,(void**)&bits,nullptr,0);
  if(!bmp)return;
  old=SelectObject(tmp,bmp);
  if(!old||!BitBlt(tmp,0,0,w,h,dc,x0,y0,SRCCOPY)){bits=nullptr;return;}
  GdiFlush();
  vector<DWORD> src(bits,bits+w*h);
  double radius=min(r.bottom-r.top,r.right-r.left)/2.,cy=(r.top+r.bottom)*.5-y0;
  double half=radius;if(field)radius=min(radius,16*unit);
  double a=r.left-x0+radius,b=r.right-x0-radius;
  auto read=[&](double x,double y){
   x=clamp(x,0.,w-1.);y=clamp(y,0.,h-1.);
   int ix=int(x),iy=int(y),jx=min(ix+1,w-1),jy=min(iy+1,h-1);
   return mix(mix(src[iy*w+ix],src[iy*w+jx],x-ix),mix(src[jy*w+ix],src[jy*w+jx],x-ix),y-iy);
  };
  // Reuse the optical profile along each straight section.
  struct Surface {double edge,shadow,dx,dy,rim,light,veil;};
  for(int y=0;y<h;y++){
   double dy=y+.5-cy;
   auto profile=[&](double dx){
    double py=copysign(max(0.,abs(dy)-half+radius),dy);
    double dist=sqrt(dx*dx+py*py),e=(radius-dist)/unit;
    double ny=py/max(1.,dist),nx=dx/max(1.,dist);
    double outside=max(0.,-e);
    // CSS dock uses two shadows and a half-pixel keyline.
    double z=(outside+6-ny*8)/12.,q=(outside+2-ny*2.5)/4.;
    double shadow=.055*.5*erfc(.7071*z)+.066*.5*erfc(.7071*q)+.15*sat(1.45-outside*unit*1.6);
    double u=sat(e/(field?13.68:min(12.,half/unit*.68)));
    double mag=refract(u)*(field?1:(.52+.48*min(1.,u*6)));
    double bend=unit*8*mag,d1=max(0.,-.7071*(nx+ny)),d2=max(0.,.7071*(nx+ny));
    double arc=sat(1-e/1.65),shoulder=sat(1-abs(e-2.55)/2.5),glint=sat(1-abs(e-4.6)/3.8);
    double light=arc*(.13+.71*d1+.51*d2+.30*ny*ny)+glint*glint*(.15*d2+.06*d1);
    double dark=shoulder*shoulder*(.052+.095*d2+.055*nx*nx);
    double key=.082*sat(1.-abs(e-.27)*1.38);
    return Surface{e,shadow,-nx*bend,-ny*bend,key+(dark>light?dark*.54:0),
      light>=dark?light:0,.62+.14*sat(-dy/half)+.08*sat(dy/half)};
   };
   auto middle=profile(0);
   DWORD tint=dy<0?mix(0xfdfeff,0xffffff,-dy/half):mix(0xfdfeff,0xf5f8fc,dy/half);
   for(int x=0;x<w;x++){
    double dx=x+.5-clamp(x+.5,a,b);
    auto p=dx==0?middle:profile(dx);
    int i=y*w+x;
    auto outside=mix(src[i],0x25324a,p.shadow);
    if(p.edge*unit<=-.5){bits[i]=outside;continue;}
    double u=x+p.dx,v=y+p.dy;
    auto sample=read(u,v);
    if(p.edge>2.5){
     int d=px(2),sx=int(u+.5),sy=int(v+.5);
     auto at=[&](int x,int y){return src[clamp(y,0,h-1)*w+clamp(x,0,w-1)];};
     auto soft=mix(mix(at(sx-d,sy),at(sx+d,sy),.5),mix(at(sx,sy-d),at(sx,sy+d),.5),.5);
     sample=mix(sample,soft,.76);
    }
    auto glass=mix(sample,tint,p.veil);
    if(field)glass=mix(glass,0xffffff,sat((p.edge-3.)/6.));
    glass=mix(mix(glass,0xffffff,p.light),0x101a2c,p.rim);
    bits[i]=mix(outside,glass,p.edge*unit+.5);
   }
  }
 }
 Lens(const Lens&)=delete;
 void finish(){
  if(bits){BitBlt(dc,x0,y0,w,h,tmp,0,0,SRCCOPY);bits=nullptr;}
 }
 ~Lens(){
  finish();if(old)SelectObject(tmp,old);if(bmp)DeleteObject(bmp);if(tmp)DeleteDC(tmp);
 }
 template<class F> void shape(double cx,double cy,double rx,double ry,DWORD ink,double opacity,F distance){
  if(!bits)return;
  cx-=x0;cy-=y0;
  for(int y=max(0,int(cy-ry*unit-1));y<min(h,int(cy+ry*unit+2));y++)
   for(int x=max(0,int(cx-rx*unit-1));x<min(w,int(cx+rx*unit+2));x++){
    double d=distance((x+.5-cx)/unit,(y+.5-cy)/unit);
    if(d*unit<.5)bits[y*w+x]=mix(bits[y*w+x],ink,opacity*sat(.5-d*unit));
   }
 }
};
static bool lensPinned=false;
static void resetLens(bool);
#ifndef TXL_READER_HOST
#include "reader_magnifier.h"
#endif
#include "reader_controls.h"
static void paint(HDC capture=nullptr){
 PAINTSTRUCT ps;HDC dc=capture?capture:BeginPaint(win,&ps);
 RECT client{0,0,width,height};
 HDC mem=CreateCompatibleDC(dc);auto bits=CreateCompatibleBitmap(dc,width,height);
 auto old=SelectObject(mem,bits);auto ft=SelectObject(mem,font);
 auto fill=[&](RECT rect,COLORREF color){SetDCBrushColor(mem,color);FillRect(mem,&rect,(HBRUSH)GetStockObject(DC_BRUSH));};
 SetBkMode(mem,TRANSPARENT);SetTextColor(mem,RGB(13,15,18));fill(client,docked?RGB(245,247,250):RGB(244,246,249));
 if(failed)DrawTextW(mem,word("failure"),-1,&client,DT_SINGLELINE|DT_CENTER|DT_VCENTER);
 else if(!pages.empty()){
  for(int n=pageAt(scrollY);n<(int)pages.size()&&n<=pageAt(scrollY)+31;n++){
   RECT b=box(n);if(b.top>=height)break;
   if(docked){
    // Integrate the two CSS shadow kernels along the outside of each straight
    // edge. Paint each gutter only once. Never change page pixels.
    auto shade=[&](int d,double dy){
     double x=(d+.5)/unit;
     auto tail=[](double v){return erfc(v*.70710678118)*.5;};
     int k=int(round(230*(.06*tail((x-dy*.5)/.5)+.085*tail((x+6-dy*4)/8))));
     return RGB(245-k,247-k,250-k);
    };
    for(int i=0;i<px(18);++i){
     if(b.left>i)fill({b.left-i-1,b.top,b.left-i,b.bottom},shade(i,0));
     if(b.right+i<width)fill({b.right+i,b.top,b.right+i+1,b.bottom},shade(i,0));
    }
    for(int i=0;i<px(12);++i){
     COLORREF a=shade(i,1),c=shade(px(12)-1-i,-1);
     int k=245-int(GetRValue(c));
     fill({b.left,b.bottom+i,b.right,b.bottom+i+1},RGB(GetRValue(a)-k,GetGValue(a)-k,GetBValue(a)-k));
    }
   }
   if(!cache.count(n)){fill(b,RGB(255,255,255));continue;}
   auto &f=*cache[n];BITMAPINFO bi{};bi.bmiHeader={sizeof(BITMAPINFOHEADER),f.w,-f.h,1,32,BI_RGB};
   int w=b.right-b.left,h=b.bottom-b.top;
   SetStretchBltMode(mem,HALFTONE);SetBrushOrgEx(mem,0,0,nullptr);
   StretchDIBits(mem,b.left,b.top,w,h,0,0,f.w,f.h,f.rgb.data(),&bi,DIB_RGB_COLORS,SRCCOPY);
   auto range=selectionRange();
   bool sel=range.includes(n);
   if(!sel&&n!=hit.page)continue;
   int a=sel?(n==range.page?range.first:0):hit.index;
   int e=sel?(n==range.lastPage&&range.last<INT_MAX?range.last+1:int(f.chars.size())):hit.index+hit.len;
   if(a>0&&a<int(f.chars.size())&&f.chars[a].low()&&f.chars[a-1].high())--a;
   if(e>0&&e<int(f.chars.size())&&f.chars[e].low()&&f.chars[e-1].high())++e;
   for(int i=max(a,0);i<min(e,int(f.chars.size()));i++){
    RECT r=f.chars[i].box();
    if(!IsRectEmpty(&r)){int y=b.top+MulDiv(r.bottom,h,f.h);
     fill({b.left+MulDiv(r.left,w,f.w),y,b.left+MulDiv(r.right,w,f.w)+1,y+px(2)},RGB(37,99,235));}
   }
  }
#ifdef TXL_READER_HOST
  if(paintExtras)paintExtras(mem);
#else
  paintWithLens(mem);
#endif
  controls::paintStrip(mem,controls::dock());
  controls::paintStrip(mem,controls::search());
  if(missing){RECT r{max(0,width-px(155)),px(61),width-px(14),px(90)};Lens(mem,r).finish();DrawTextW(mem,word("missing"),-1,&r,DT_SINGLELINE|DT_CENTER|DT_VCENTER);}
 }
 BitBlt(dc,0,0,width,height,mem,0,0,SRCCOPY);
 SelectObject(mem,ft);SelectObject(mem,old);DeleteObject(bits);DeleteDC(mem);if(!capture)EndPaint(win,&ps);
}

static LRESULT CALLBACK events(HWND h,UINT m,WPARAM w,LPARAM l){
#ifndef TXL_READER_HOST
 if(m==lensReady){
  if(w==lensToken.load()){
   {lock_guard g(mx);lensView=move(lensResult);}
   lensPaintPoint=lensPoint;lensPaintPage=lensPage;InvalidateRect(h,nullptr,FALSE);
  }
  return 0;
 }
 if(m!=WM_MOUSEMOVE||controls::at({GET_X_LPARAM(l),GET_Y_LPARAM(l)})==controls::None)lensEvent(h,m,w,l);
 else resetLens(false);
#endif
 bool ctrl=GetKeyState(VK_CONTROL)<0; POINT p{GET_X_LPARAM(l),GET_Y_LPARAM(l)};
 switch(m){
 case WM_GETMINMAXINFO:if(!docked){auto q=(MINMAXINFO*)l;q->ptMinTrackSize={px(200),px(210)};return 0;}break;
 case WM_CTLCOLOREDIT:
  if(edit&&HWND(l)==edit){
   SetTextColor(HDC(w),RGB(13,15,18));SetBkColor(HDC(w),RGB(255,255,255));
   SetDCBrushColor(HDC(w),RGB(255,255,255));return LRESULT(GetStockObject(DC_BRUSH));
  }
  break;
 case WM_ERASEBKGND:return 1;
 case WM_PAINT:paint();return 0;
 case WM_PRINTCLIENT:paint((HDC)w);return 0;
 case WM_SIZE:{
  if(w==SIZE_MINIMIZED){stopDrag();cache.clear();scheduled.clear();lock_guard g(mx);++epoch;jobs.clear();completed.clear();cv.notify_all();return 0;}
  double ratio=scale(),y=scrollY;
  width=LOWORD(l);height=HIWORD(l);
  if(edit)controls::placeEdit();
  if(!pages.empty()){layout();scrollY=y*scale()/ratio;request();}return 0;
 }
 case WM_DPICHANGED_AFTERPARENT:case WM_DPICHANGED:{
  UINT dpi=m==WM_DPICHANGED?LOWORD(w):GetDpiForWindow(h);
  if(!dpi)return 0;
  double ratio=scale();
  unit=dpi/96.;
  auto next=CreateFontW(-px(12),0,0,0,FW_NORMAL,0,0,0,DEFAULT_CHARSET,0,0,ANTIALIASED_QUALITY,0,L"Segoe UI");
  if(next){
   if(edit)SendMessageW(edit,WM_SETFONT,(WPARAM)next,TRUE);
   if(font)DeleteObject(font);
   font=next;
  }
  if(edit)controls::placeEdit();
  if(!pages.empty()){layout();scrollY*=scale()/ratio;request();}
  if(m==WM_DPICHANGED&&l&&!(GetWindowLongPtrW(h,GWL_STYLE)&WS_CHILD)){
   auto r=(RECT*)l;
   SetWindowPos(h,nullptr,r->left,r->top,r->right-r->left,r->bottom-r->top,SWP_NOZORDER|SWP_NOACTIVATE);
  }
  return 0;
 }
 case update:{
  vector<Size> s;vector<shared_ptr<Frame>> frames;bool found=false;CopyTask copied;
  {lock_guard g(mx);s.swap(sizesIn);frames.swap(completed);failed=errorIn;
   if(finishedCopy.token){copied=move(finishedCopy);finishedCopy={};}
   if(!outlineIn.empty())toc.swap(outlineIn);
   if(resultSeq&&resultSeq==searchEpoch){hit=result;found=true;resultSeq=0;selected=-1;missing=hit.page<0;}}
  cv.notify_all();
  if(!s.empty()){
   bool initial=pages.empty();int n=pageAt(scrollY);double dy=initial?0:scrollY-offsets[n];
   pages=move(s);layout();
   if(initial)savePosition(false);else scrollY=offsets[clamp(n,0,int(pages.size())-1)]+dy;
#ifdef TXL_READER_HOST
   if(restorePage>=0){
    int k=clamp(int(restorePage),0,int(pages.size())-1);
    scrollY=offsets[k]+(restorePage-floor(restorePage))*(offsets[k+1]-offsets[k])-height*.5;
    restorePage=-1;
   }
#endif
  }
#ifdef TXL_READER_HOST
  if(stale&&!frames.empty()){cache.clear();stale=false;}
#endif
  for(auto &f:frames){
   if(any_of(scheduled.begin(),scheduled.end(),[&](auto j){return j.page==f->page&&j.w==f->w&&j.h==f->h;}))cache[f->page]=f;
  }
  if(found&&hit.page>=0){seekHit=true;jump(hit.page);}
  if(seekHit&&hit.page>=0&&cache.count(hit.page)){
   seekHit=false;
   auto &f=*cache[hit.page];
   if(hit.index>=0&&hit.index<int(f.chars.size())&&(found||any_of(frames.begin(),frames.end(),[](auto f){return f->page==hit.page;}))){
    auto b=box(hit.page);scrollY=offsets[hit.page]+double(f.chars[hit.index].top)*(b.bottom-b.top)/f.h-height*.35;
   }
  }
  if(failed){stopDrag();InvalidateRect(h,nullptr,FALSE);}
  else{request();if(selecting)extendSelection(prevPoint);publishCopy(copied);}
  return 0;
 }
 case WM_MOUSEWHEEL:{
  if(!docked&&!ctrl&&!selecting&&!drag&&!IsWindowVisible(edit)&&width>=px(110)){
   controls::fold(true);
  }
  ScreenToClient(h,&p);double delta=GET_WHEEL_DELTA_WPARAM(w)/120.;
  if(ctrl)setZoom(zoom*pow(1.12,delta),p.x,p.y);
  else{if(GET_KEYSTATE_WPARAM(w)&MK_SHIFT)panX-=px(72)*delta;else scrollY-=px(88)*delta;request();}
  if(selecting)extendSelection(p);
  return 0;
 }
 case WM_MOUSEHWHEEL:panX+=px(60)*GET_WHEEL_DELTA_WPARAM(w)/120.;request();return 0;
 case WM_TIMER:
  if(w==controls::dockTimer)controls::tick();
  if(w==selectionTimer)scrollSelection();

  return 0;
 case WM_MOUSELEAVE:controls::hover(POINT{-1,-1});return 0;
 case WM_MOUSEMOVE:
  if(drag){scrollY-=p.y-prevPoint.y;panX-=p.x-prevPoint.x;prevPoint=p;request();}
  else if(selecting)extendSelection(p);
  else controls::hover(p);
  return 0;
 case WM_LBUTTONDOWN:case WM_MBUTTONDOWN:{
  if(!readable())return 0;
  SetFocus(h);
  if(m==WM_LBUTTONDOWN){
   auto action=controls::at(p);
   if(action!=controls::None){if(action==controls::Page&&controls::compact)controls::fold(false);else controls::activate(action);return 0;}
  }
  const int page=pageAt(scrollY+p.y);
#ifdef TXL_READER_HOST
  if(pointCite&&m==WM_LBUTTONDOWN){
   auto b=box(page);
   if(PtInRect(&b,p)&&cache.count(page)){
    auto callback=pointCite;pointCite=nullptr;
    callback(page+1,(p.x-b.left)*pages[page].w/(b.right-b.left),(p.y-b.top)*pages[page].h/(b.bottom-b.top));
   }
   return 0;
  }
#endif
  resetReaderInput();
  if(m==WM_LBUTTONDOWN&&cache.count(page)&&GetKeyState(VK_SPACE)>=0){
   auto b=box(page);auto frame=cache.at(page);
   POINT local{MulDiv(p.x-b.left,frame->w,b.right-b.left),MulDiv(p.y-b.top,frame->h,b.bottom-b.top)};
   for(const auto& link:frame->links)if(PtInRect(&link.bounds,local)&&link.page<int(pages.size())){
#ifdef TXL_READER_HOST
    if(!link.uri.empty()&&openUri&&openUri(link.uri))return 0;
#endif
    if(link.page<0)continue;
    remember();selected=-1;scrollY=offsets[link.page];
    if(link.top>=0)scrollY+=clamp(pages[link.page].h-link.top,0.,pages[link.page].h)*scale()-height*.25;
    request();return 0;
   }
  }
  selected=endPage=page;anchor=endChar=charAt(selected,p);
  drag=m==WM_MBUTTONDOWN||anchor<0||GetKeyState(VK_SPACE)<0;selecting=!drag;
  if(drag)selected=-1;
  prevPoint=p;SetCapture(h);InvalidateRect(h,nullptr,FALSE);return 0;
 }
 case WM_LBUTTONUP:case WM_MBUTTONUP:
  if(selecting)extendSelection(p);
  stopDrag();return 0;
 case WM_CANCELMODE:case WM_CAPTURECHANGED:stopDrag();return 0;
 case WM_COPY:copySelection();return 0;
 case WM_DROPFILES:{auto drop=(HDROP)w;wchar_t buf[32768];for(UINT i=0;i<12&&DragQueryFileW(drop,i,buf,32768);i++)launch(buf);DragFinish(drop);return 0;}
 case WM_KEYDOWN:
  if(ctrl&&w=='O')launch(choose(h));
  else if(ctrl&&w=='W')PostMessageW(h,WM_CLOSE,0,0);
  else if(ctrl&&w=='A')selectAllText();
  else if(ctrl&&(w=='C'||w==VK_INSERT))copySelection();
  else if(ctrl&&w=='F')focusSearch(false);
  else if(ctrl&&w=='G')focusSearch(true);
  else if(ctrl&&w=='B')onOutline();
  else if(w==VK_F3){
   if(!IsWindowVisible(edit)||controls::numbering())focusSearch(false);
   if(GetWindowTextLengthW(edit))findText(GetKeyState(VK_SHIFT)<0);
  }
  else if(w==VK_F11)controls::fullScreen();
  else if(w==VK_ESCAPE){if(controls::focused&&!IsWindowVisible(edit))controls::fullScreen();else{controls::dismiss();resetReaderInput();}}
  else if(w==VK_HOME)jump(0);
  else if(w==VK_END)jump(int(pages.size())-1);
  else if(w==VK_LEFT||w==VK_RIGHT)jump(current()+(w==VK_LEFT?-1:1));
  else if(w==VK_DOWN||w==VK_UP||w==VK_NEXT||w==VK_PRIOR||w==VK_SPACE){
   scrollY+=(w==VK_DOWN||w==VK_UP?px(50):height*.9)*((w==VK_UP||w==VK_PRIOR)?-1:1);request();
  }else if(ctrl&&(w=='0'||w==VK_OEM_PLUS||w==VK_OEM_MINUS||w==VK_ADD||w==VK_SUBTRACT))
   setZoom(w=='0'?1:zoom*((w==VK_OEM_PLUS||w==VK_ADD)?1.15:1/1.15),width/2,height/2);
  return 0;
 case WM_DESTROY:controls::stopMotion();if(controls::labelFont){DeleteObject(controls::labelFont);controls::labelFont=nullptr;}
 {std::lock_guard l(mx);done=true;}cv.notify_all();PostQuitMessage(0);return 0;
 }
 return DefWindowProcW(h,m,w,l);
}
#ifndef TXL_READER_HOST
int WINAPI wWinMain(HINSTANCE instance,HINSTANCE,LPWSTR,int){
 SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
 SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
 int argc;LPWSTR* argv=CommandLineToArgvW(GetCommandLineW(),&argc);
 wchar_t buf[32768];GetModuleFileNameW(nullptr,buf,32768);exe=buf;
 en=PRIMARYLANGID(GetUserDefaultUILanguage())!=LANG_CHINESE;
 if(SUCCEEDED(SHGetFolderPathW(nullptr,CSIDL_LOCAL_APPDATA,nullptr,0,buf)))profile=fs::path(buf)/L"TeXline";
 vector<wstring> files;
 for(int i=1;i<argc;i++){
  wstring a=argv[i];
  if(a==L"--en")en=true;else if(a==L"--zh")en=false;
  else if(a==L"--user-data-dir"&&i+1<argc)profile=argv[++i];
  else if(a==L"--verify-dir"&&i+1<argc){testing=true;i++;}
  else if(!_wcsicmp(fs::path(a).extension().c_str(),L".pdf")&&files.size()<12)files.push_back(a);
 }
 LocalFree(argv);
 if(files.empty())file=choose(nullptr);else file=files[0];
 if(file.empty())return 0;
 for(size_t i=1;i<files.size();i++)launch(files[i]);
 handle=CreateFileW(file.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_RANDOM_ACCESS,nullptr);
 auto mod=library(exe.parent_path()/L"pdfium.dll");
 if(!mod||!pdf.load(mod)||handle==INVALID_HANDLE_VALUE||GetFileType(handle)!=FILE_TYPE_DISK){
  if(!testing)MessageBoxW(nullptr,word("failure"),L"TeXline",MB_ICONERROR);return 2;
 }
 BY_HANDLE_FILE_INFORMATION st{};
 if(!profile.empty()&&GetFileInformationByHandle(handle,&st)){
  DWORD id[]={st.dwVolumeSerialNumber,st.nFileIndexHigh,st.nFileIndexLow,st.ftLastWriteTime.dwHighDateTime,st.ftLastWriteTime.dwLowDateTime};
  positionKey=digest(id,sizeof(id));
 }
 WNDCLASSW wc{};wc.hInstance=instance;wc.lpfnWndProc=events;wc.lpszClassName=L"TeXlineReader";
 wc.hCursor=LoadCursorW(nullptr,IDC_ARROW);wc.hIcon=LoadIconW(instance,MAKEINTRESOURCEW(1));RegisterClassW(&wc);
 RECT work{};SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
 int w=min(950L,work.right-work.left-36),h=min(1180L,work.bottom-work.top-36);
 win=CreateWindowW(wc.lpszClassName,(file.filename().wstring()+L"   ·   TeXline").c_str(),WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,
  max(0L,(work.right-w)/2),max(0L,(work.bottom-h)/2),w,h,nullptr,nullptr,instance,nullptr);
 if(!win)return 3;
 unit=GetDpiForWindow(win)/96.;
 font=CreateFontW(-px(12),0,0,0,FW_NORMAL,0,0,0,DEFAULT_CHARSET,0,0,ANTIALIASED_QUALITY,0,L"Segoe UI");
 edit=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|ES_AUTOHSCROLL,width-px(226),px(16),px(212),px(30),win,nullptr,instance,nullptr);
 SendMessageW(edit,EM_SETLIMITTEXT,256,0);SendMessageW(edit,WM_SETFONT,(WPARAM)font,0);
 oldEdit=(WNDPROC)SetWindowLongPtrW(edit,GWLP_WNDPROC,(LONG_PTR)searchProc);
 DragAcceptFiles(win,TRUE);ShowWindow(win,SW_SHOW);UpdateWindow(win);
 thread t(worker);
 MSG msg{};while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
 t.join();savePosition(true);DeleteObject(font);CloseHandle(handle);FreeLibrary(mod);return failed?1:0;
}



#endif
