// Windows preview adapter. PDFium is never entered concurrently, including teardown.
#include "../reader/pdfium_core.h"
namespace native_preview {
using namespace std;
using namespace texline_pdf;
static bool enabled(){
    wchar_t value[4]{};
    return GetEnvironmentVariableW(L"TEXLINE_PDFIUM_PREVIEW",value,4)==1&&value[0]==L'1';
}
using Bytes=vector<unsigned char>;
static mutex serial,delivery;
static HMODULE module=nullptr;
static unsigned readerLeases=0; // Protected by serial, including between paint jobs.
struct Doc {
    WindowSlot* owner; uint64_t generation;
    string key; shared_ptr<Bytes> source; H handle=nullptr;
    int count=0; map<H,string> names;
    Doc(WindowSlot* w,uint64_t gen,string id):owner(w),generation(gen),key(move(id)){}
    ~Doc(){if(handle)pdf.CloseDocument(handle);}
};
struct Packet {string key;shared_ptr<Bytes> data;bool pdfFile;};
static map<string,Packet> packets;
static map<string,unique_ptr<Doc>> docs;
static string packet(Doc& doc,shared_ptr<Bytes> data,bool file=false){
    unsigned char nonce[16];if(BCryptGenRandom(nullptr,nonce,sizeof(nonce),BCRYPT_USE_SYSTEM_PREFERRED_RNG))return {};
    auto token=wideToUtf8(digest(nonce,sizeof(nonce)));if(token.empty())return {};
    lock_guard guard(delivery);
    size_t n=data->size();
    for(auto& [_,p]:packets)n+=p.data->size();
    if(packets.size()>=10||n>96*1024*1024)return {};
    packets.emplace(token,Packet{doc.key,move(data),file});
    return token;
}
static bool serve(const string& uri,ICoreWebView2WebResourceRequestedEventArgs* args){
    constexpr string_view prefix="https://texline.pdf/native/";
    if(!uri.starts_with(prefix))return false;
    Packet p;
    {
        lock_guard guard(delivery);
        auto it=packets.find(uri.substr(prefix.size()));
        if(it!=packets.end()){p=move(it->second);packets.erase(it);}
    }
    auto s=p.data?SHCreateMemStream(p.data->data(),UINT(p.data->size())):nullptr;
    ICoreWebView2WebResourceResponse* r=nullptr;
    wstring headers=L"Access-Control-Allow-Origin: https://texline.app\r\nCache-Control: no-store\r\nContent-Type: ";
    headers+=p.pdfFile?L"application/pdf":L"image/png";
    g_app.env->CreateWebResourceResponse(s,s?200:404,s?L"OK":L"Not Found",headers.c_str(),&r);
    if(r){args->put_Response(r);r->Release();}
    if(s)s->Release();
    return true;
}
static void collect(){
    erase_if(docs,[](auto& pair){auto& d=*pair.second;return g_app.shuttingDown||d.generation!=d.owner->generation.load();});
    {lock_guard guard(delivery);erase_if(packets,[](auto& p){return !docs.contains(p.second.key);});}
    if(!readerLeases&&docs.empty()&&module){pdf.DestroyLibrary();FreeLibrary(module);module=nullptr;}
}
static void released(WindowSlot& slot){
    // Main thread must not wait for an in-flight raster. Use the host's shutdown barrier.
    g_app.activeRpcWorkers.fetch_add(1);
    thread([]{
        {lock_guard guard(serial);collect();}
        if(g_app.activeRpcWorkers.fetch_sub(1)==1){lock_guard guard(g_app.rpcDrainMu);g_app.rpcDrainCv.notify_all();}
    }).detach();
}
static bool init(){
    if(module)return true;
    module=library(fs::path(g_app.exeDir)/L"reader/pdfium.dll");
    if(!module)return false;
    if(!pdf.load(module)){FreeLibrary(module);module=nullptr;return false;}
    pdf.InitLibrary();return true;
}
static Json openPdf(WindowSlot* owner,uint64_t gen,const string& id,const Json* p){
    auto path=wArg(p,"path");
    if(docs.size()>=8||docs.contains(id)||path.empty()||path.find(L'\0')!=wstring::npos||
       !fs::path(path).is_absolute()||_wcsicmp(fs::path(path).extension().c_str(),L".pdf")||
       path.starts_with(L"\\\\")||path.find(L':',2)!=wstring::npos)return {};
    auto lower=fs::path(path).lexically_normal().wstring();transform(lower.begin(),lower.end(),lower.begin(),::towlower);
    if((bArg(p,"preview")||(lower.find(L"\\v22\\")!=wstring::npos&&lower.find(L"\\previews\\")!=wstring::npos))
       &&!g_app.previews.allowsPdf(path))return {};
    // Snapshot, never hold a lock on the compiler's destination after this read.
    unique_ptr<void,decltype(&CloseHandle)> f(CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr),CloseHandle);
    LARGE_INTEGER size{};
    if(f.get()==INVALID_HANDLE_VALUE){f.release();return {};}
    if(GetFileType(f.get())!=FILE_TYPE_DISK||!GetFileSizeEx(f.get(),&size)||size.QuadPart<5||size.QuadPart>48*1024*1024)return {};
    size_t total=size.LowPart;for(auto& [_,v]:docs)total+=v->source->size();
    if(total>80*1024*1024||!init())return {};
    auto d=make_unique<Doc>(owner,gen,id);
    auto& buf=d->source;buf=make_shared<Bytes>(size.LowPart);DWORD n;
    if(!ReadFile(f.get(),buf->data(),size.LowPart,&n,nullptr)||n!=size.LowPart||memcmp(buf->data(),"%PDF-",5))return {};
    f.reset();
    d->handle=pdf.LoadMemDocument64(buf->data(),buf->size(),nullptr);
    if(!d->handle||(d->count=pdf.GetPageCount(d->handle))<=0||d->count>10000)return {};
    auto names=pdf.CountNamedDests(d->handle);
    if(names>16000)return {};
    for(unsigned i=0;i<names;i++){
        wchar_t label[512]={};long len=sizeof(label);
        H dest=pdf.GetNamedDest(d->handle,i,label,&len);
        if(dest&&len>2&&len<=long(sizeof(label)))d->names.emplace(dest,wideToUtf8(wstring(label,(len/2)-1)));
    }
    Json r=Json::object();r["pages"]=d->count;docs.emplace(id,move(d));return r;
}
static Json destination(Doc& d,H dest){
    int index=pdf.Dest_GetDestPageIndex(d.handle,dest);
    if(index<0||index>=d.count)return {};
    U n=0;float values[4]={};
    auto mode=pdf.Dest_GetView(dest,&n,values);
    static const char* modes[]={"","XYZ","Fit","FitH","FitV","FitR","FitB","FitBH","FitBV"};
    if(!mode||mode>8||n>4)return {};
    Json a=Json::array();a.push(index);Json type=Json::object();type["name"]=modes[mode];a.push(move(type));
    if(mode==1){
        int x=0,y=0,z=0;float left=0,top=0,zoom=0;
        if(!pdf.Dest_GetLocationInPage(dest,&x,&y,&z,&left,&top,&zoom))return {};
        a.push(x?Json(double(left)):Json());a.push(y?Json(double(top)):Json());a.push(z?Json(double(zoom)):Json());
    }else for(U i=0;i<n;i++)a.push(double(values[i]));
    return a;
}
static Json links(Doc& d,H page){
    Json list=Json::array();
    H link;int i=0;
    while(pdf.Link_Enumerate(page,&i,&link)){
        if(i>4096)return {};
        RectF b;if(!pdf.Link_GetAnnotRect(link,&b))return {};
        Json v=Json::object();v["subtype"]="Link";
        for(float x:{b.left,b.bottom,b.right,b.top})v["rect"].push(double(x));
        H dest=pdf.Link_GetDest(d.handle,link);
        if(!dest){
            auto a=pdf.Link_GetAction(link);
            if(!a)return {};
            if(pdf.Action_GetType(a)==1)dest=pdf.Action_GetDest(d.handle,a);
            else if(pdf.Action_GetType(a)==3){
                char url[4096]={};auto len=pdf.Action_GetURIPath(d.handle,a,url,sizeof(url));
                if(!len||len>sizeof(url))return {};
                string s(url,len-1);
                if(!s.starts_with("https://")&&!s.starts_with("http://")&&!s.starts_with("mailto:"))return {};
                v["url"]=s;
            }else return {};
        }
        if(dest){
            auto a=destination(d,dest);if(a.type!=Json::Array)return {};
            v["dest"]=move(a);if(d.names.contains(dest))v["label"]=d.names.at(dest);
        }
        list.push(move(v));
    }
    return list;
}
static Json textRuns(H doc,H t,bool only){
    if(!t)return {};
    auto count=pdf.Text_CountChars(t);
    if(count<0||count>50000)return {};
    Json rows=Json::array();wstring run;RectF box{};
    auto flush=[&]{
        if(run.empty())return;
        Json item=Json::array();item.push(wideToUtf8(run));
        if(!only)for(float x:{box.left,box.bottom,box.right,box.top})item.push(double(x));
        rows.push(move(item));run.clear();
    };
    TextUnits units(doc,t);
    for(int i=0;i<count;i++){
        unsigned ch=units(i);
        if(highUnit(ch)&&i+1<count&&lowUnit(units(i+1))){
            ch=0x10000+((ch-0xd800)<<10)+(units(i+1)-0xdc00);
            ++i;
        }
        if(ch==10||ch==13){if(!only)flush();continue;}
        // Keep the painted glyph. An unmapped glyph must not silently
        // join two runs into one searchable word.
        if(!ch||ch>0x10ffff||(ch>=0xd800&&ch<=0xdfff))ch=0xfffd;
        if(!only){
            RectF b;
            if(!pdf.Text_GetLooseCharBox(t,i,&b)||b.right<=b.left||b.top<=b.bottom){
                if(ch==32){run+=L' ';flush();continue;}
                double l,r,u,v;if(!pdf.Text_GetCharBox(t,i,&l,&r,&u,&v))return {};
                b={float(l),float(v),float(r),float(u)};
            }
            if(!run.empty()&&(abs(box.top-b.top)>.5||abs(box.bottom-b.bottom)>.5||abs(b.left-box.right)>1.5||run.size()>=24))flush();
            if(run.empty())box=b;else box.right=b.right;
        }
        if(ch>65535){ch-=65536;run+=wchar_t(0xd800+(ch>>10));ch=0xdc00+(ch&1023);}
        run+=wchar_t(ch);
        if(!only&&ch==32)flush();
    }
    flush();return rows;
}
static void put32(Bytes& out,unsigned n){
    for(int i=3;i>=0;i--)out.push_back((n>>(8*i))&255);
}
static void chunk(Bytes& out,const char* type,const Bytes& data){
    put32(out,unsigned(data.size()));auto offset=out.size();
    out.insert(out.end(),type,type+4);out.insert(out.end(),data.begin(),data.end());
    put32(out,crc32(0,out.data()+offset,uInt(data.size()+4)));
}
// Encode RGB in place over the opaque BGRA buffer. No page bytes in JSON.
static shared_ptr<Bytes> png(Bytes& pixels,int w,int h,atomic_bool& cancelled){
    auto out=make_shared<Bytes>(initializer_list<unsigned char>{137,80,78,71,13,10,26,10});
    Bytes header;put32(header,w);put32(header,h);header.insert(header.end(),{8,2,0,0,0});chunk(*out,"IHDR",header);
    size_t src=0,dst=0;
    for(int i=0;i<h;i++){
        if(cancelled)return {};
        for(int j=0;j<w;j++,src+=4){
            auto b=pixels[src],g=pixels[src+1],r=pixels[src+2];
            if(!j)pixels[dst++]=0;
            pixels[dst++]=r;pixels[dst++]=g;pixels[dst++]=b;
        }
    }
    U bound=compressBound(U(dst));Bytes data(bound);
    if(compress2(data.data(),&bound,pixels.data(),U(dst),1)!=Z_OK||cancelled)return {};
    data.resize(bound);chunk(*out,"IDAT",data);chunk(*out,"IEND",{});return out;
}
static Json process(WindowSlot* slot,uint64_t gen,string key,const Json& p,atomic_bool& cancelled){
    lock_guard lock(serial);
    struct Clean {~Clean(){collect();}} clean;
    if(slot->generation!=gen||g_app.shuttingDown||cancelled)return {};
    auto op=sArg(&p,"action");
    if(op=="open")return openPdf(slot,gen,key,&p);
    if(!docs.contains(key))return {};
    Doc& d=*docs.at(key);
    if(slot!=d.owner||d.generation!=gen)return {};
    if(op=="close"){docs.erase(key);return true;}
    if(op=="destination"){
        auto label=sArg(&p,"name");
        for(const auto& [dest,name]:d.names)if(name==label)return destination(d,dest);
        return {};
    }
    int n=iArg(&p,"page")-1;
    if(n<0||n>=d.count)return {};
    ScopedPage page(d.handle,n);if(!page.page)return {};
    if(op=="geometry"){
        double w,h;RectF bounds{};
        if(!pdf.GetPageSizeByIndex(d.handle,n,&w,&h)||!(w>0&&h>0&&w<=50000&&h<=50000)||pdf.Page_GetRotation(page.page)!=0)return {};
        // PDFium resolves inherited page-tree boxes here, unlike GetMediaBox.
        if(!pdf.GetPageBoundingBox(page.page,&bounds)||bounds.left||bounds.bottom||
            abs(bounds.right-w)>.01||abs(bounds.top-h)>.01)return {};
        Json r=Json::object();r["width"]=w;r["height"]=h;return r;
    }
    if(op=="text"||op=="runs")return textRuns(d.handle,page.load(),op=="text");
    if(op=="links")return links(d,page.page);
    if(op!="render")return {};
    int w=iArg(&p,"w"),h=iArg(&p,"h"),fw=iArg(&p,"fw"),fh=iArg(&p,"fh"),x=iArg(&p,"x"),y=iArg(&p,"y");
    if(min({w,h,fw,fh})<=0||max(w,h)>16384||max(fw,fh)>100000||int64_t(w)*h>12000000||
       x< -100000||x>100000||y< -100000||y>100000)return {};
    Pause pause{1,[](Pause* p)->int{return g_app.shuttingDown||static_cast<atomic_bool*>(p->data)->load();},&cancelled};
    Bytes raw(size_t(w)*h*4,255);
    if(!raster(page.page,raw.data(),w,h,x,y,fw,fh,pause))return {};
    auto data=png(raw,w,h,cancelled);if(!data||cancelled)return {};
    Json result=Json::object();result["hash"]=wideToUtf8(digest(data->data(),U(data->size())));
    result["token"]=packet(d,data);return result;
}
struct Work {string doc;shared_ptr<atomic_bool> stop;};
static mutex workLock;
static map<string,Work> working;
static void invoke(WindowSlot& slot,const Json& id,const Json* p){
    auto op=sArg(p,"action"),key=sArg(p,"session"),ticket=sArg(p,"ticket");
    if(!enabled()||!p||key.empty()||key.size()>64||ticket.size()>64)return sendResponse(slot,id,Json());
    if(op=="discard"){
        lock_guard l(delivery);
        auto it=packets.find(sArg(p,"token"));
        if(it!=packets.end()&&it->second.key==key)packets.erase(it);
        return sendResponse(slot,id,true);
    }
    if(op=="cancel"||op=="close"){
        lock_guard l(workLock);
        for(auto& [k,w]:working)if(w.doc==key&&(op=="close"||k==ticket))*w.stop=true;
        if(op=="cancel")return sendResponse(slot,id,true);
    }
    auto flag=make_shared<atomic_bool>(false);
    if(op!="close"){
        lock_guard l(workLock);
        if(working.size()>=(op=="source"?24u:16u)||!working.emplace(ticket,Work{key,flag}).second)return sendResponse(slot,id,Json());
    }
    runAsyncRpc(slot,id,[sp=&slot,gen=slot.generation.load(),key,ticket,flag,args=*p,op](){
        Json r;
        try{r=process(sp,gen,key,args,*flag);}catch(...){r=Json();}
        if(op!="close"){lock_guard l(workLock);working.erase(ticket);}
        return r;
    });
}
}
